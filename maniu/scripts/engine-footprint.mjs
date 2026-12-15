/** 已裁掉的工作区与最终分发的引擎载荷分别检查。 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import removed from '../pruned-packages.json' with { type: 'json' }

const pruned = new Set(Object.values(removed))
const roots = new Set([...Object.keys(removed), 'snapshots', 'benchmarks', 'website', 'python'])

/**
 * @param {string[]} paths 仓库相对路径，使用正斜杠。
 * @returns {string[]} 重新出现的已裁剪目录。
 */
export function restoredRoots(paths) {
  const restored = new Set()
  for (const file of paths) {
    const parts = file.toLowerCase().split('/')
    for (let i = 1; i <= Math.min(3, parts.length); i++) {
      const prefix = parts.slice(0, i).join('/')
      if (roots.has(prefix)) restored.add(prefix)
    }
  }
  return [...restored].sort()
}

/**
 * @param {string} directory 打包后的 resources 目录，只扫描宿主与随附运行时。
 * @returns {void} 发现旧工作区依赖或已删除的运行时载荷时阻止发布。
 */
export function verifyPackagedEngine(directory) {
  function visit(path) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, entry.name)
      const name = entry.name.toLowerCase()
      if (entry.isSymbolicLink()) throw new Error('引擎载荷含未展开的链接 ' + full)
      if (entry.isDirectory()) {
        if (pruned.has('@deepseek-ai/' + name) || /^(?:libreoffice(?:-kit)?|python(?:3(?:\.\d+)?)?)$/u.test(name)) {
          throw new Error('引擎载荷含已裁剪组件 ' + full)
        }
        visit(full)
      } else if (/^(?:python(?:3(?:\.\d+)?)?|soffice)(?:\.exe)?$/u.test(name)) {
        throw new Error('引擎载荷含已裁剪程序 ' + full)
      }
    }
  }
  visit(join(directory, 'dsh'))
  if (readdirSync(directory).includes('runtime')) visit(join(directory, 'runtime'))
}
