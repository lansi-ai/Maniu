/** 比较官方标签，不 fetch 仓库。--watch 保存最后一次结果，相同结果静默。 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import semver from 'semver'
import { auditEngine, inspectCandidate } from './engine-audit.mjs'

const endpoint = 'https://api.github.com/repos/deepseek-ai/deepseek-harness/git/matching-refs/tags/dsh-v'
const staleMs = 48 * 60 * 60 * 1000

/**
 * @param {unknown} refs 官方标签列表。
 * @param {string} version 主线锁定版本。
 * @returns 按语义版本排序后的最新提交和更新数量，含预发布。
 */
export function releases(refs, version) {
  if (!Array.isArray(refs)) throw new Error('无法读取 DSH 标签')
  const tags = []
  for (const item of refs) {
    const prefix = 'refs/tags/dsh-v'
    if (typeof item?.ref !== 'string' || !item.ref.startsWith(prefix)) continue
    const tag = item.ref.slice(prefix.length)
    if (semver.valid(tag) !== tag) continue
    if (!/^[0-9a-f]{40}$/u.test(item.object?.sha)) throw new Error('缺少标签对象 ' + tag)
    tags.push({ version: tag, commit: item.object.sha, type: item.object.type })
  }
  const latest = tags.sort((a, b) => semver.rcompare(a.version, b.version))[0]
  if (!latest || latest.type !== 'commit') throw new Error('最新标签没有直接指向可识别的提交')
  if (!tags.some(tag => tag.version === version)) throw new Error('上游标签列表缺少已锁定版本')
  return { latest, ahead: tags.filter(tag => semver.gt(tag.version, version)).length }
}

/**
 * @param {object} previous 上次检查记录。
 * @param {object} result 本次结果。未知状态不能刷新上次成功时间。
 * @param {number} now 当前毫秒时间戳。
 * @returns 去重后的状态和是否需报告。
 */
export function transition(previous, result, now) {
  const known = result.status !== 'unknown'
  const since = previous.lastSuccess ?? previous.since ?? now
  const stale = !known && now - since >= staleMs
  const signature = JSON.stringify(known ? result : { status: 'unknown', stale })
  const overdue = known && now - since >= staleMs
  return {
    changed: signature !== previous.signature || overdue,
    record: { since, lastSuccess: known ? now : previous.lastSuccess, checked: now, signature, stale, overdue, result },
  }
}

async function check() {
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(20000), redirect: 'error' })
  if (!response.ok) throw new Error('GitHub HTTP ' + response.status)
  const audit = auditEngine()
  const { latest, ahead } = releases(await response.json(), audit.engine.version)
  const review = ahead ? inspectCandidate(latest.commit, audit) : { status: 'current' }
  return { active: audit.engine.version, latest: latest.version, commit: latest.commit, ahead,
    ...review, restored: audit.restored }
}

async function main() {
  const { values } = parseArgs({ options: { watch: { type: 'boolean' } } })
  let result
  try {
    result = await check()
  } catch (error) {
    result = { status: 'unknown', reason: error.message }
  }
  if (!values.watch) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    const dir = resolve(import.meta.dirname, '../logs')
    const file = resolve(dir, 'engine-watch.json')
    mkdirSync(dir, { recursive: true })
    let previous = {}
    try {
      previous = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const { record, changed } = transition(previous, result, Date.now())
    const tmp = file + '.' + process.pid
    writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n')
    renameSync(tmp, file)
    if (changed) console.log(JSON.stringify({ ...result, stale: record.stale, overdue: record.overdue }))
  }
  if (result.status === 'unknown') process.exitCode = 2
  else if (result.restored.length) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
