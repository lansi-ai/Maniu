/** 发布 profile 的拼装：来源目录、文档目录替换、云端地址物化、落盘与用户设置合并。 */
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  composeReleasePatch,
  materializeReleaseProfile,
  mergeUserOverridesIntoReleasePatch,
  releaseProfileSourceDir,
  RELEASE_PROFILE_SOURCES,
} from '../src/profile.ts'

const scratchDirs: string[] = []
const previousCloudBaseUrl = process.env.LCODER_CLOUD_BASE_URL

/** 用户区段横幅；与 profile.ts 的常量同文。 */
const USER_BANNER = '# lcoder:user-overrides'

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lcoder-profile-'))
  scratchDirs.push(dir)
  return dir
}

/** 装配源：文档目录占位行、两条 `!!js` 云端地址与一条工作台出厂默认模型。 */
function writeSource(dir: string, documentsLine = '    documentsDirectory: \'D:/old/documents\''): void {
  writeFileSync(join(dir, RELEASE_PROFILE_SOURCES[0]), '- insert:\n    - id: webserver\n      name: \'@deepseek-ai/dsh-host-webserver\'\n')
  writeFileSync(join(dir, RELEASE_PROFILE_SOURCES[1]), [
    '- id: workspace-controller',
    '  config:',
    documentsLine,
    '- id: llm-pi-ai',
    '  name: \'@deepseek-ai/dsh-llm-pi-ai\'',
    '  config:',
    '    providers:',
    '      lcoder-cloud:',
    '        displayName: 慢牛云',
    "        baseURL: !!js process.env.LCODER_CLOUD_BASE_URL || 'http://127.0.0.1:5091/v1'",
    '        models:',
    '          - id: hy4-flash-free',
    '            name: HY4-Flash-Free',
    '- id: agent-default-model',
    '  config:',
    '    provider: deepseek-official',
    '    model: deepseek-flash',
    '- insert:',
    '    - id: lcoder-cloud',
    '      config:',
    "        baseUrl: !!js process.env.LCODER_CLOUD_BASE_URL || 'http://127.0.0.1:5091/v1'",
    '',
  ].join('\n'))
  for (const file of RELEASE_PROFILE_SOURCES.slice(2, 4)) writeFileSync(join(dir, file), `- id: ${file}\n`)
  writeFileSync(join(dir, RELEASE_PROFILE_SOURCES[4]), [
    `- id: ${RELEASE_PROFILE_SOURCES[4]}`,
    '- id: agent-preset-registry',
    '  config:',
    '    default: standard',
    '- id: agent-default-model',
    '  config:',
    '    provider: lcoder-cloud',
    '    model: hy4-flash-free',
    '',
  ].join('\n'))
}

/** 用户设置页写回的覆盖块：改默认模型、加自定义 provider、同步云端模型列表。 */
const USER_EDITS = [
  '',
  '- id: agent-default-model',
  '  config:',
  '    provider: lcoder-cloud',
  '    model: deepseek-v4.1-flash',
  '',
  '- id: llm-pi-ai',
  '  name: \'@deepseek-ai/dsh-llm-pi-ai\'',
  '  config:',
  '    providers:',
  '      lcoder-cloud:',
  '        displayName: 慢牛云',
  "        baseURL: 'https://first.test/v1'",
  '        models:',
  '          - id: deepseek-v4.1-flash',
  '          - id: my-model',
  '      my-proxy:',
  '        displayName: 我的代理',
  '        api: openai-completions',
  "        baseURL: 'https://proxy.test/v1'",
  '',
].join('\n')

/** 夹具发布基线；块顺序刻意让默认模型有多条、llm-pi-ai 只有一条。 */
const UNIT_RELEASE = [
  '- id: llm-pi-ai',
  '  name: \'@deepseek-ai/dsh-llm-pi-ai\'',
  '  config:',
  '    providers:',
  '      lcoder-cloud:',
  "        baseURL: 'https://factory.test/v1'",
  '        models:',
  '          - id: hy4-flash-free',
  '- id: agent-preset-registry',
  '  config:',
  '    default: standard',
  '- id: agent-default-model',
  '  config:',
  '    provider: lcoder-cloud',
  '    model: hy4-flash-free',
  '',
].join('\n')

/** 最后一条默认模型覆盖的 `provider/model`。 */
function lastDefaultModel(text: string): string | undefined {
  const tail = text.slice(text.lastIndexOf('- id: agent-default-model'))
  const match = /provider:\s*(\S+)[\s\S]*?\n\s*model:\s*(\S+)/u.exec(tail)
  return match === null ? undefined : `${match[1]}/${match[2]}`
}

/** 用户区段正文（不含发布基线）。 */
function userSection(text: string): string {
  return text.slice(text.indexOf(USER_BANNER))
}

/** 某个片段出现的次数。 */
function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1
}

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
  if (previousCloudBaseUrl === undefined) Reflect.deleteProperty(process.env, 'LCODER_CLOUD_BASE_URL')
  else process.env.LCODER_CLOUD_BASE_URL = previousCloudBaseUrl
})

describe('releaseProfileSourceDir', () => {
  it('发布态取 resources/profile', () => {
    expect(releaseProfileSourceDir(true, join('C:', 'app', 'resources')))
      .toBe(join('C:', 'app', 'resources', 'profile'))
  })

  it('开发态取仓内 lcoder', () => {
    expect(releaseProfileSourceDir(false, 'ignored')).toMatch(/lcoder$/u)
  })
})

describe('composeReleasePatch', () => {
  it('按固定顺序拼接四层并把文档目录换成本 home 的真实目录', () => {
    const dir = scratch()
    writeSource(dir)
    const target = 'E:\\home\\documents'
    const composed = composeReleasePatch(dir, target)
    expect(composed).toContain(`    documentsDirectory: '${target}'`)
    expect(composed).not.toContain('D:/old/documents')
    expect(composed).toContain('- id: workspace-controller')
    for (const file of RELEASE_PROFILE_SOURCES.slice(2)) expect(composed).toContain(`- id: ${file}`)
  })

  it('YAML 单引号路径里的引号翻倍', () => {
    const dir = scratch()
    writeSource(dir)
    const path = 'E:\\it\'s here'
    expect(composeReleasePatch(dir, path)).toContain(`documentsDirectory: '${path.replaceAll("'", "''")}'`)
  })

  it('把云端 baseURL 的 !!js 物化成单引号字面量，只替换两条地址行', () => {
    const dir = scratch()
    writeSource(dir)
    const composed = composeReleasePatch(dir, 'E:\\home\\documents', 'https://cloud.test/v1')
    expect(composed).not.toContain('baseURL: !!js')
    expect(composed).not.toContain('baseUrl: !!js')
    expect(composed).not.toContain('LCODER_CLOUD_BASE_URL')
    expect(composed).toContain("        baseURL: 'https://cloud.test/v1'")
    expect(composed).toContain("        baseUrl: 'https://cloud.test/v1'")
  })

  it('装配源缺文档目录行时直接失败', () => {
    const dir = scratch()
    writeSource(dir, '    other: value')
    expect(() => composeReleasePatch(dir, 'E:\\home')).toThrow(/documentsDirectory/u)
  })
})

describe('mergeUserOverridesIntoReleasePatch', () => {
  it('旧文件没有用户改动时保留发布基线，并写下基线摘要与空用户区段', () => {
    const merged = mergeUserOverridesIntoReleasePatch(UNIT_RELEASE, UNIT_RELEASE, 'https://new.test/v1')
    expect(merged.startsWith(UNIT_RELEASE.trimEnd())).toBe(true)
    expect(merged).toContain('# lcoder:release-baseline-digests ')
    expect(merged).toContain(USER_BANNER)
    expect(userSection(merged)).not.toContain('- id:')
  })

  it('保留用户改过的角色绑定，同名块只留最后一条', () => {
    const existing = `${UNIT_RELEASE}- id: agent-preset-registry\n  config:\n    default: drafting\n\n- id: agent-preset-registry\n  config:\n    default: maniu\n`
    const merged = mergeUserOverridesIntoReleasePatch(UNIT_RELEASE, existing, 'https://new.test/v1')
    expect(userSection(merged)).toContain('default: maniu')
    expect(userSection(merged)).not.toContain('default: drafting')
    expect(occurrences(merged, '- id: agent-preset-registry')).toBe(2)
  })

  it('识别基线区段里的就地改动，合并后连跑两次不再变化', () => {
    const edited = UNIT_RELEASE.replace(
      '- id: agent-default-model\n  config:\n    provider: lcoder-cloud\n    model: hy4-flash-free',
      '- id: agent-default-model\n  config:\n    provider: deepseek-official\n    model: deepseek-pro',
    )
    const merged = mergeUserOverridesIntoReleasePatch(UNIT_RELEASE, edited, 'https://new.test/v1')
    expect(lastDefaultModel(merged)).toBe('deepseek-official/deepseek-pro')
    expect(occurrences(merged, '- id: agent-default-model')).toBe(2)
    expect(mergeUserOverridesIntoReleasePatch(UNIT_RELEASE, merged, 'https://new.test/v1')).toBe(merged)
  })

  it('默认模型 provider/model 缺一就不保留，退回发布基线', () => {
    const existing = `${UNIT_RELEASE}- id: agent-default-model\n  config:\n    provider: ''\n    model: ''\n`
    const merged = mergeUserOverridesIntoReleasePatch(UNIT_RELEASE, existing, 'https://new.test/v1')
    expect(occurrences(merged, '- id: agent-default-model')).toBe(1)
    expect(lastDefaultModel(merged)).toBe('lcoder-cloud/hy4-flash-free')
  })

  it('默认模型取最后一条有效覆盖，跳过后面空值的那条', () => {
    const existing = `${UNIT_RELEASE}- id: agent-default-model\n  config:\n    provider: lcoder-cloud\n    model: deepseek-v4.1-flash\n\n- id: agent-default-model\n  config:\n    provider: ''\n    model: ''\n`
    const merged = mergeUserOverridesIntoReleasePatch(UNIT_RELEASE, existing, 'https://new.test/v1')
    expect(lastDefaultModel(merged)).toBe('lcoder-cloud/deepseek-v4.1-flash')
    expect(occurrences(merged, '- id: agent-default-model')).toBe(2)
  })

  it('llm-pi-ai 始终把 lcoder-cloud.baseURL 物化成本次地址', () => {
    const existing = `${UNIT_RELEASE}- id: llm-pi-ai\n  config:\n    providers:\n      lcoder-cloud:\n        baseURL: !!js process.env.LCODER_CLOUD_BASE_URL || 'https://old.test/v1'\n        models:\n          - id: my-model\n`
    const merged = mergeUserOverridesIntoReleasePatch(UNIT_RELEASE, existing, 'https://new.test/v1')
    expect(userSection(merged)).toContain("baseURL: 'https://new.test/v1'")
    expect(userSection(merged)).not.toContain('!!js')
    expect(userSection(merged)).toContain('- id: my-model')
  })

  it('llm-pi-ai 缺 lcoder-cloud provider 时告警并回退发布基线', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const existing = `${UNIT_RELEASE}- id: llm-pi-ai\n  config:\n    providers:\n      other:\n        baseURL: 'https://other.test/v1'\n`
    const merged = mergeUserOverridesIntoReleasePatch(UNIT_RELEASE, existing, 'https://new.test/v1')
    expect(merged).not.toContain('other.test')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('lcoder-cloud'))
  })

  it('旧文件结构不合法时告警并原样回退发布基线', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const merged = mergeUserOverridesIntoReleasePatch(UNIT_RELEASE, '- id: agent-default-model\n\tconfig: [oops\n', 'https://new.test/v1')
    expect(merged).toBe(UNIT_RELEASE)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('回退纯发布基线'))
  })

  it('只换了云端地址时不会把旧基线当成用户改动', () => {
    const oldRelease = UNIT_RELEASE.replace('https://factory.test/v1', 'https://old.test/v1')
    const merged = mergeUserOverridesIntoReleasePatch(UNIT_RELEASE, oldRelease, 'https://new.test/v1')
    expect(userSection(merged)).not.toContain('- id:')
  })
})

describe('materializeReleaseProfile', () => {
  it('只写 profiles/lcoder 的三件，并建好文档目录', () => {
    const home = scratch()
    const sources = scratch()
    writeSource(sources)
    const profileDir = materializeReleaseProfile(home, sources)
    expect(profileDir).toBe(join(home, 'profiles', 'lcoder'))
    expect(readFileSync(join(profileDir, 'cordis.yml'), 'utf8')).toBe('[]\n')
    const documents = join(home, 'documents')
    expect(readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8'))
      .toContain(`documentsDirectory: '${documents.replaceAll("'", "''")}'`)
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')) as {
      name: string
      dsh: { profile: { bundles: string[] } }
    }
    expect(manifest.name).toBe('dsh-profile-lcoder')
    expect(manifest.dsh.profile.bundles).toEqual(['@deepseek-ai/dsh-base'])
  })

  it('发布态把宿主依赖树的 node_modules 接进 profile，重复落盘可覆盖旧链接', () => {
    const home = scratch()
    const sources = scratch()
    const modules = scratch()
    writeSource(sources)
    const profileDir = materializeReleaseProfile(home, sources, modules)
    expect(lstatSync(join(profileDir, 'node_modules')).isSymbolicLink()).toBe(true)
    expect(() => materializeReleaseProfile(home, sources, modules)).not.toThrow()
  })

  it('无旧文件时是标准出厂：默认模型 hy4-flash-free，没有用户区段', () => {
    const home = scratch()
    const sources = scratch()
    writeSource(sources)
    const patch = readFileSync(join(materializeReleaseProfile(home, sources), 'cordis.patch.yml'), 'utf8')
    expect(lastDefaultModel(patch)).toBe('lcoder-cloud/hy4-flash-free')
    expect(patch).not.toContain(USER_BANNER)
  })

  it('重启后保留用户默认模型与自定义 provider，云端 baseURL 跟随新地址', () => {
    const home = scratch()
    const sources = scratch()
    writeSource(sources)
    process.env.LCODER_CLOUD_BASE_URL = 'https://first.test/v1'
    const patchPath = join(materializeReleaseProfile(home, sources), 'cordis.patch.yml')
    const factory = readFileSync(patchPath, 'utf8')
    expect(lastDefaultModel(factory)).toBe('lcoder-cloud/hy4-flash-free')

    writeFileSync(patchPath, `${factory}${USER_EDITS}`)
    process.env.LCODER_CLOUD_BASE_URL = 'https://second.test/v1'
    materializeReleaseProfile(home, sources)

    const merged = readFileSync(patchPath, 'utf8')
    expect(lastDefaultModel(merged)).toBe('lcoder-cloud/deepseek-v4.1-flash')
    expect(userSection(merged)).toContain('my-proxy')
    expect(userSection(merged)).toContain("baseURL: 'https://second.test/v1'")
    expect(merged).not.toContain('https://first.test/v1')
    expect(occurrences(merged, 'https://second.test/v1')).toBe(3)

    materializeReleaseProfile(home, sources)
    expect(readFileSync(patchPath, 'utf8')).toBe(merged)
  })

  it('旧文件不是合法 YAML 时告警并安全回退纯发布基线', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const home = scratch()
    const sources = scratch()
    writeSource(sources)
    const patchPath = join(materializeReleaseProfile(home, sources), 'cordis.patch.yml')
    writeFileSync(patchPath, '- id: agent-default-model\n\tconfig:\n    provider: oops\n')
    expect(() => materializeReleaseProfile(home, sources)).not.toThrow()
    const patch = readFileSync(patchPath, 'utf8')
    expect(lastDefaultModel(patch)).toBe('lcoder-cloud/hy4-flash-free')
    expect(patch).not.toContain('oops')
    expect(warn).toHaveBeenCalled()
  })
})
