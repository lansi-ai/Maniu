/** 运行期自检：窄列竖排表格问题的解析、展示文案与自动修复指令。 */
import { describe, expect, it } from 'vitest'

import { translate } from '../src/locale.ts'
import {
  buildPortalChunkPrompt,
  buildPortalShellPrompt,
  buildProjectPrototypeRegeneratePrompt,
  buildPrototypeRuntimeFixPrompt,
} from '../src/prototype/prompt.ts'
import type { PrototypeBlueprintFeature } from '../src/prototype/blueprint.ts'
import { DEFAULT_PROTOTYPE_LIBRARY } from '../src/prototype/libraries.ts'
import {
  createRuntimeAuditId,
  parseRuntimeAuditResult,
  runtimeAuditIssueDetail,
  runtimeAuditIssueLabelKey,
  runtimeAuditSummary,
} from '../src/prototype/runtime-audit.ts'
import type { RuntimeAuditIssue } from '../src/prototype/runtime-audit.ts'

const ISSUE = {
  kind: 'squished-table',
  message: '窄屏表格列被严重挤压成竖排文字（宽 20px）',
  selector: 'td.col-name',
  context: '无线蓝牙耳机',
} satisfies RuntimeAuditIssue

function feature(id: string, name = id, navGroup = '默认'): PrototypeBlueprintFeature {
  return { id, name, navGroup, mustHave: ['table'], keyRules: [`${id} 的规则`] }
}

describe('窄列竖排表格问题', () => {
  it('解析回传结果时保留类别、选择器与上下文', () => {
    const result = parseRuntimeAuditResult({
      type: 'lcoder-audit-result',
      auditId: 'audit-1',
      ok: false,
      issues: [ISSUE],
    })
    expect(result?.ok).toBe(false)
    expect(result?.issues[0]).toEqual(ISSUE)
  })

  it('类别有中文与英文展示文案，摘要也覆盖它', () => {
    const key = runtimeAuditIssueLabelKey('squished-table')
    expect(translate('zh', key)).toBe('窄屏表格列被挤压成竖排文字')
    expect(translate('en', key)).toBe('Table columns are squeezed into vertical text on narrow screens')
    const summary = runtimeAuditSummary([ISSUE], (name, params) => translate('zh', name, params))
    expect(summary).toContain('窄屏表格列被挤压成竖排文字')
    expect(runtimeAuditIssueDetail(ISSUE)).toBe('td.col-name · 无线蓝牙耳机')
  })

  it('自动修复指令要求把表格改成移动端卡片列表', () => {
    const prompt = buildPrototypeRuntimeFixPrompt({
      currentHtml: '<!doctype html><html><body><table><tr><td>无线蓝牙耳机</td></tr></table></body></html>',
      issues: [ISSUE],
    })
    expect(prompt).toContain('窄屏表格列被挤压成竖排文字（td.col-name）')
    expect(prompt).toContain('改为移动端卡片列表布局')
    expect(prompt).toContain('确保标题横排可读')
    expect(prompt).toContain('移动端卡片行')
  })
})

describe('手机端排版铁律进入三段提示词与规范引用', () => {
  const rules = [
    '严禁用多列 `<table>` 展示商品、订单或流水',
    '导航分组去套娃',
    '禁止页面顶部堆大段规则说明',
  ]

  it('整端提示词、外壳提示词与分片提示词都带三条铁律', () => {
    const mobileConfig = {
      portal: 'user' as const,
      library: DEFAULT_PROTOTYPE_LIBRARY,
      scene: '商城零售',
      device: 'mobile' as const,
      darkTheme: true,
    }
    const prompts = [
      buildProjectPrototypeRegeneratePrompt({
        mode: 'single',
        requirement: { id: 'REQ-01', title: '商城', state: '已确认', text: '' },
        portals: [mobileConfig],
      }),
      buildPortalShellPrompt('user', [feature('user.orders', '订单', '订单')], mobileConfig),
      buildPortalChunkPrompt('admin', { chunkId: 'c1', index: 1, total: 1 }, [feature('admin.orders', '订单', '订单')], {
        ...mobileConfig,
        portal: 'admin',
      }),
    ]
    for (const prompt of prompts) {
      expect(prompt).toContain('手机端排版铁律')
      for (const rule of rules) expect(prompt).toContain(rule)
    }
  })

  it('自检标识保持非空且每次不同', () => {
    expect(createRuntimeAuditId()).not.toBe(createRuntimeAuditId())
  })
})
