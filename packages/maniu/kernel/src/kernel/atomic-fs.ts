/**
 * 规格库落盘的原子写与同根写锁。
 *
 * 两种失败模式分开处理：写到一半的进程退出会留下半截 YAML；两个进程同时
 * 「读编号 → 写新文件」会各自算出同一个空号。原子写让读者只看到旧内容或新内容，
 * 写锁把同一个 `.spec` 根的「读-改-写」串行化。
 *
 * 锁按规格根作用：不同 `.spec` 互不阻塞；同一根内嵌套调用（批准提案时再建需求）
 * 直接执行，不重复抢锁。
 */
import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve as resolvePath } from 'node:path'

/** Windows 上 rename 撞上杀毒扫描或索引器时的瞬时错误码；短重试即可消失。 */
const TRANSIENT_RENAME_CODES: ReadonlySet<string> = new Set(['EPERM', 'EBUSY', 'EACCES'])

const RENAME_ATTEMPTS = 5
const RENAME_BACKOFF_MS = 10

/** 锁目录超过这个年龄视为持有者已退出。 */
const LOCK_STALE_MS = 10_000

/** 等锁总时长上限；超过就失败，不无限挂住调用方。 */
const LOCK_WAIT_MS = 5_000
const LOCK_POLL_MIN_MS = 10
const LOCK_POLL_MAX_MS = 50

/** 同根嵌套持有的层数；只有最外层真正占用锁目录。 */
const heldDepths = new Map<string, number>()

let tempCounter = 0

/** 同步等待：`Atomics.wait` 是 Node 里唯一不引入异步边界的 sleep。 */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** 从抛出物上取系统错误码；不是 Node 错误时返回 undefined。 */
function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { readonly code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

/** rename，瞬时占用错误按极短退避重试；其它错误立即抛出。 */
function renameWithRetry(from: string, to: string): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(from, to)
      return
    } catch (error: unknown) {
      const code = errorCode(error)
      if (attempt >= RENAME_ATTEMPTS || code === undefined || !TRANSIENT_RENAME_CODES.has(code)) throw error
      sleepSync(RENAME_BACKOFF_MS)
    }
  }
}

/**
 * 原子写一个文本文件：先写同目录临时文件，再 rename 替换目标。
 *
 * 同目录保证 rename 在同一卷上；读者要么看到旧文件，要么看到完整的新文件。
 * 失败时删除临时文件并把原错误抛回，目标文件保持原样。
 * @param targetPath - 目标文件的绝对或相对路径。
 * @param content - 要写入的完整文本。
 */
export function writeFileAtomicSync(targetPath: string, content: string): void {
  const dir = dirname(targetPath)
  mkdirSync(dir, { recursive: true })
  tempCounter += 1
  const tempPath = join(dir, `.${basename(targetPath)}.${String(process.pid)}.${String(tempCounter)}.tmp`)
  try {
    writeFileSync(tempPath, content, 'utf8')
    renameWithRetry(tempPath, targetPath)
  } catch (error: unknown) {
    rmSync(tempPath, { force: true })
    throw error
  }
}

/** 锁目录年龄超过过期时间，判定持有进程已经退出。 */
function isStaleLock(lockDir: string): boolean {
  try {
    return Date.now() - statSync(lockDir).mtimeMs > LOCK_STALE_MS
  } catch (error: unknown) {
    // 检查与删除之间锁被释放：当作已释放，让下一轮 mkdir 重新争用。
    if (errorCode(error) === 'ENOENT') return true
    throw error
  }
}

/** 抢占锁目录，必要时清掉过期锁；等到上限仍拿不到就失败。 */
function acquireLock(lockDir: string): void {
  mkdirSync(dirname(lockDir), { recursive: true })
  const deadline = Date.now() + LOCK_WAIT_MS
  let wait = LOCK_POLL_MIN_MS
  for (;;) {
    try {
      mkdirSync(lockDir)
      return
    } catch (error: unknown) {
      if (errorCode(error) !== 'EEXIST') throw error
    }
    if (isStaleLock(lockDir)) {
      rmSync(lockDir, { recursive: true, force: true })
      continue
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `规格库写锁等待超时（${lockDir}）：另一个进程仍在写同一个 .spec；稍后重试，或确认没有进程在写后删除该目录`,
      )
    }
    sleepSync(wait)
    wait = Math.min(LOCK_POLL_MAX_MS, wait * 2)
  }
}

/**
 * 在同一个规格根的写锁内执行同步操作。
 *
 * 同一进程内对同一根的嵌套调用直接执行 `fn`，不重复占用锁目录；
 * 不同根各自独立。`fn` 抛错时同样释放锁。
 * @param specRoot - 规格根（`.spec`）；不存在时按需创建，供第一次立项使用。
 * @param fn - 需要串行化的读-改-写操作。
 * @returns `fn` 的返回值。
 */
export function withSpecLock<T>(specRoot: string, fn: () => T): T {
  const key = resolvePath(specRoot)
  const depth = heldDepths.get(key) ?? 0
  if (depth > 0) {
    heldDepths.set(key, depth + 1)
    try {
      return fn()
    } finally {
      const remaining = (heldDepths.get(key) ?? 1) - 1
      if (remaining > 0) heldDepths.set(key, remaining)
      else heldDepths.delete(key)
    }
  }

  const lockDir = join(key, '.write.lock')
  acquireLock(lockDir)
  heldDepths.set(key, 1)
  try {
    return fn()
  } finally {
    heldDepths.delete(key)
    rmSync(lockDir, { recursive: true, force: true })
  }
}
