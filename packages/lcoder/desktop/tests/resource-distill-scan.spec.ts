/** 资源库 AI 沉淀的代码目录扫描：跳过依赖与产物、优先配置样式、守住三项硬预算。 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  RESOURCE_SCAN_FILE_LIMIT_BYTES, RESOURCE_SCAN_FILE_LIMIT_COUNT, RESOURCE_SCAN_TOTAL_LIMIT_BYTES,
  scanResourceCodeDirectory,
} from '../src/resource-distill-scan.ts'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lcoder-resource-scan-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function write(relativePath: string, content: string): void {
  const full = join(root, relativePath)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

describe('scanResourceCodeDirectory', () => {
  it('跳过 node_modules 与 dist，配置文件与全局样式排在最前', () => {
    write('node_modules/a.css', '.ignored{}')
    write('dist/b.js', 'ignored()')
    write('src/Home.tsx', 'export default function Home() { return null }')
    write('src/tokens.css', ':root { --accent: #3b82f6; }')
    write('tailwind.config.ts', 'export default {}')
    write('src/pages/Detail.vue', '<template><main /></template>')

    const result = scanResourceCodeDirectory(root)
    const paths = result.files.map(file => file.relativePath)
    expect(result.dirName).not.toBe('')
    expect(paths).not.toContain('node_modules/a.css')
    expect(paths).not.toContain('dist/b.js')
    expect(paths.slice(0, 2).sort()).toEqual(['src/tokens.css', 'tailwind.config.ts'])
    expect(paths).toContain('src/Home.tsx')
  })

  it('单文件截断到 24 KB 且正文总量不超过 80 KB', () => {
    write('tailwind.config.ts', 'export default {}')
    write('globals.css', `/* ${'x'.repeat(RESOURCE_SCAN_FILE_LIMIT_BYTES * 2)} */`)
    for (let index = 0; index < 20; index += 1) {
      write(`src/pages/Page${String(index)}.tsx`, `// ${'y'.repeat(10 * 1024)}\nexport default null`)
    }

    const result = scanResourceCodeDirectory(root)
    expect(result.files.length).toBeLessThanOrEqual(RESOURCE_SCAN_FILE_LIMIT_COUNT)
    expect(result.skippedCount).toBeGreaterThan(0)
    const huge = result.files.find(file => file.relativePath === 'globals.css')
    expect(huge).toBeDefined()
    expect(Buffer.byteLength(huge?.content ?? '', 'utf8')).toBeLessThanOrEqual(RESOURCE_SCAN_FILE_LIMIT_BYTES)
    const total = result.files.reduce((sum, file) => sum + Buffer.byteLength(file.content, 'utf8'), 0)
    expect(total).toBeLessThanOrEqual(RESOURCE_SCAN_TOTAL_LIMIT_BYTES)
  })

  it('文件数超过 24 个时丢弃剩余项并计入跳过数', () => {
    for (let index = 0; index < 30; index += 1) write(`src/Chip${String(index)}.css`, `.c${String(index)}{}`)
    const result = scanResourceCodeDirectory(root)
    expect(result.files).toHaveLength(RESOURCE_SCAN_FILE_LIMIT_COUNT)
    expect(result.skippedCount).toBe(30 - RESOURCE_SCAN_FILE_LIMIT_COUNT)
  })
})
