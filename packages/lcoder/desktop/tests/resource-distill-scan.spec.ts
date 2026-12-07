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

  it('单文件截断到 24 KB 且正文总量不超过 160 KB', () => {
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

  it(`文件数超过 ${String(RESOURCE_SCAN_FILE_LIMIT_COUNT)} 个时丢弃剩余项并计入跳过数`, () => {
    const count = RESOURCE_SCAN_FILE_LIMIT_COUNT + 10
    for (let index = 0; index < count; index += 1) write(`src/Chip${String(index)}.css`, `.c${String(index)}{}`)
    const result = scanResourceCodeDirectory(root)
    expect(result.files).toHaveLength(RESOURCE_SCAN_FILE_LIMIT_COUNT)
    expect(result.skippedCount).toBe(count - RESOURCE_SCAN_FILE_LIMIT_COUNT)
  })

  it('跳过测试、声明与构建配置，四档排序让样式和页面优先于普通脚本', () => {
    write('src/Widget.spec.tsx', 'export default null')
    write('src/Widget.test.js', 'test()')
    write('src/types.d.ts', 'declare const x: number')
    write('vite.config.ts', 'export default {}')
    write('vitest.config.ts', 'export default {}')
    write('tsconfig.app.json', '{}')
    write('tests/fixture.css', '.ignored{}')
    write('__tests__/fixture.vue', '<template />')
    write('scripts/build.js', 'build()')
    write('delivery/demo.css', '.ignored{}')
    write('e2e/flow.ts', 'flow()')
    write('cypress/support.ts', 'support()')
    write('playwright/flow.ts', 'flow()')
    write('src/main.ts', 'const main = 1')
    write('src/router.ts', 'const routes = []')
    write('src/components/Card.tsx', 'export default null')
    write('src/pages/Detail.vue', '<template><main /></template>')
    write('src/theme.css', ':root { --accent: #3b82f6; }')

    const paths = scanResourceCodeDirectory(root).files.map(file => file.relativePath)
    for (const ignored of [
      'src/Widget.spec.tsx', 'src/Widget.test.js', 'src/types.d.ts', 'vite.config.ts',
      'vitest.config.ts', 'tsconfig.app.json', 'tests/fixture.css', '__tests__/fixture.vue',
      'scripts/build.js', 'delivery/demo.css', 'e2e/flow.ts', 'cypress/support.ts',
      'playwright/flow.ts',
    ]) expect(paths).not.toContain(ignored)
    expect(paths[0]).toBe('src/theme.css')
    expect(paths).toContain('src/router.ts')
    expect(paths).toContain('src/components/Card.tsx')
    // 页面型组件排在普通脚本之前。
    expect(paths.indexOf('src/pages/Detail.vue')).toBeLessThan(paths.indexOf('src/main.ts'))
  })

  it('30 个字母序靠前的普通源码不挤掉样式与页面，且全部纳入预算', () => {
    write('src/styles/base.css', ':root { --accent: #3b82f6; }')
    write('src/pages/Home.vue', '<template><main /></template>')
    write('src/pages/Detail.vue', '<template><main /></template>')
    for (let index = 0; index < 30; index += 1) {
      write(`src/app/a${String(index).padStart(2, '0')}.ts`, `export const a${String(index)} = ${String(index)}`)
    }

    const result = scanResourceCodeDirectory(root)
    const paths = result.files.map(file => file.relativePath)
    expect(paths.slice(0, 3).sort()).toEqual(['src/pages/Detail.vue', 'src/pages/Home.vue', 'src/styles/base.css'])
    expect(result.skippedCount).toBe(0)
    expect(paths).toHaveLength(33)
    for (let index = 0; index < 30; index += 1) {
      expect(paths).toContain(`src/app/a${String(index).padStart(2, '0')}.ts`)
    }
  })
})
