/**
 * 环境档案的读取：`.spec/env.yaml` 是命令登记与凭据引用的唯一来源。
 *
 * 读不懂就抛，不当空档案用——命令面（`cmd_run`）与部署（`/deploy`）都按这份档案说话，
 * 静默当成空档案会让「未登记的命令一律拒绝」这条闸形同虚设。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

import { Command, Env } from '../schema/spec.js'
import { writeFileAtomicSync } from './atomic-fs.js'
import { loadProject } from './project-store.js'

/** `.spec/env.yaml` 在规格库里的路径。 */
export function envPath(root: string): string {
  return join(root, 'env.yaml')
}

/**
 * 写 `.spec/env.yaml`。写前过一遍 schema，避免写出坏文件。
 * @param root - 规格根。
 * @param env - 待落盘的环境档案。
 * @returns 落盘路径。
 */
export function saveEnv(root: string, env: Env): string {
  const path = envPath(root)
  const data = Env.parse(env)
  writeFileAtomicSync(path, stringifyYaml(data, { lineWidth: 0 }))
  return path
}

/**
 * 登记或更新 `.spec/env.yaml` 中的一条命令；若文件尚不存在则自动基于 `project.yaml` 初始化。
 * @param root - 规格根。
 * @param input - 待登记的命令字段。
 * @returns 落盘路径、规范化后的命令对象及是否为新增。
 */
export function upsertEnvCommand(
  root: string,
  input: {
    readonly id: string
    readonly name?: string | undefined
    readonly cmd: string
    readonly cwd?: string | undefined
    readonly exec?: Command['exec'] | undefined
  },
): { readonly path: string; readonly command: Command; readonly created: boolean } {
  const path = envPath(root)
  let env: Env
  if (existsSync(path)) {
    env = loadEnv(root)
  } else {
    const project = loadProject(root)
    env = Env.parse({
      repo: {
        url: project?.repo.url ?? 'local',
        branch: project?.repo.branch ?? 'main',
        push_mode: 'branch',
      },
      commands: [],
      credentials: [],
    })
  }
  const trimmedName = input.name?.trim()
  const command = Command.parse({
    id: input.id.trim(),
    ...(trimmedName !== undefined && trimmedName !== '' ? { name: trimmedName } : {}),
    cmd: input.cmd.trim(),
    cwd: input.cwd?.trim() || '.',
    exec: input.exec ?? 'ai-confirm',
  })
  const existingIndex = env.commands.findIndex(entry => entry.id === command.id)
  const created = existingIndex < 0
  const nextCommands = created
    ? [...env.commands, command]
    : env.commands.map((entry, index) => (index === existingIndex ? command : entry))
  saveEnv(root, { ...env, commands: nextCommands })
  return { path, command, created }
}

/**
 * 读 `.spec/env.yaml`。
 * @param root - 规格根。
 * @returns 校验过的环境档案。
 */
export function loadEnv(root: string): Env {
  return Env.parse(parseYaml(readFileSync(join(root, 'env.yaml'), 'utf8')))
}

/**
 * 按 id 取登记的命令。
 * @param root - 规格根。
 * @param id - 命令 id。
 * @returns 命令定义。
 * @throws 未登记时抛出，并把可用命令与其权限档一起报出来。
 */
export function findCommand(root: string, id: string): Command {
  const env = loadEnv(root)
  const command = env.commands.find(entry => entry.id === id)
  if (command === undefined) {
    throw new Error(
      `未登记的命令：${id}。可用命令：${env.commands.map(entry => `${entry.id}(${entry.exec})`).join(', ') || '(空)'}`,
    )
  }
  return command
}
