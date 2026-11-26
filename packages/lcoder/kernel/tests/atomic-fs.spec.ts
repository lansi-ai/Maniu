/**
 * 原子写与同规格根写锁的行为测：读者永远看不到半截文件，跨进程写同一根的
 * 读-改-写不会交错，锁过期能自愈，嵌套调用不因重复抢锁挂住。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { withSpecLock, writeFileAtomicSync } from '../src/kernel/atomic-fs.js'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lcoder-atomic-'))
  dirs.push(dir)
  return dir
}

describe('writeFileAtomicSync', () => {
  it('覆盖写后只剩目标文件，没有临时文件残留', () => {
    const dir = makeDir()
    const target = join(dir, 'tasks', 'T-01.yaml')

    writeFileAtomicSync(target, 'state: drafting\n')
    writeFileAtomicSync(target, 'state: closed\n')

    expect(readFileSync(target, 'utf8')).toBe('state: closed\n')
    expect(readdirSync(join(dir, 'tasks'))).toEqual(['T-01.yaml'])
  })

  it('目标位置写不进去时抛错，原内容保持完好且清理临时文件', () => {
    const dir = makeDir()
    // rename 到目录上必然失败；目录里的原有文件必须原样保留。
    const target = join(dir, 'blocked.yaml')
    mkdirSync(target)
    writeFileSync(join(target, 'keep.yaml'), 'keep: true\n', 'utf8')

    expect(() => {
      writeFileAtomicSync(target, 'state: closed\n')
    }).toThrow()

    expect(readFileSync(join(target, 'keep.yaml'), 'utf8')).toBe('keep: true\n')
    expect(readdirSync(dir).filter(name => name.endsWith('.tmp'))).toEqual([])
  })
})

describe('withSpecLock', () => {
  it('持锁期间其它进程抢不到同一把锁，释放后锁目录消失', () => {
    const root = join(makeDir(), '.spec')
    mkdirSync(root, { recursive: true })
    const lockDir = join(root, '.write.lock')

    let childResult = ''
    withSpecLock(root, () => {
      const script = [
        'const { mkdirSync } = require(\'node:fs\')',
        `try { mkdirSync(${JSON.stringify(lockDir)}); console.log('acquired') }`,
        'catch (error) { console.log(error.code) }',
      ].join('\n')
      const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' })
      childResult = child.stdout.trim()
      expect(existsSync(lockDir)).toBe(true)
    })

    expect(childResult).toBe('EEXIST')
    expect(existsSync(lockDir)).toBe(false)
  })

  it('过期锁目录会被清理后重新取得', () => {
    const root = join(makeDir(), '.spec')
    mkdirSync(root, { recursive: true })
    const lockDir = join(root, '.write.lock')
    mkdirSync(lockDir)
    const stale = new Date(Date.now() - 60_000)
    utimesSync(lockDir, stale, stale)

    expect(withSpecLock(root, () => 'ok')).toBe('ok')
    expect(existsSync(lockDir)).toBe(false)
  })

  it('同根嵌套调用直接执行，不挂起；内层结束后外层仍持锁', () => {
    const root = join(makeDir(), '.spec')
    mkdirSync(root, { recursive: true })
    const lockDir = join(root, '.write.lock')
    const order: string[] = []

    const value = withSpecLock(root, () => {
      order.push('outer')
      const inner = withSpecLock(root, () => {
        order.push('inner')
        return 'inner-value'
      })
      expect(existsSync(lockDir)).toBe(true)
      return inner
    })

    expect(value).toBe('inner-value')
    expect(order).toEqual(['outer', 'inner'])
    expect(existsSync(lockDir)).toBe(false)
  })

  it('不同规格根各持各的锁', () => {
    const first = join(makeDir(), '.spec')
    const second = join(makeDir(), '.spec')
    mkdirSync(first, { recursive: true })
    mkdirSync(second, { recursive: true })

    withSpecLock(first, () => {
      const observed = withSpecLock(second, () => ({
        first: existsSync(join(first, '.write.lock')),
        second: existsSync(join(second, '.write.lock')),
      }))
      expect(observed).toEqual({ first: true, second: true })
    })

    expect(existsSync(join(first, '.write.lock'))).toBe(false)
    expect(existsSync(join(second, '.write.lock'))).toBe(false)
  })

  it('操作抛错后锁照常释放', () => {
    const root = join(makeDir(), '.spec')
    mkdirSync(root, { recursive: true })

    expect(() => withSpecLock(root, () => {
      throw new Error('boom')
    })).toThrow('boom')

    expect(existsSync(join(root, '.write.lock'))).toBe(false)
  })
})
