// @vitest-environment jsdom
/** T-353：11 套内置设计系统、令牌契约、规范包往返、快速微调与旧标识解析。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { translate } from '../src/locale.ts'
import { validateDesignLibraryForCloud } from '../src/cloud/resources.ts'
import {
  BUILTIN_PROTOTYPE_LIBRARIES,
  buildDesignSystemFiles,
  buildMiniSpecimenPreviewHtml,
  buildMobileSpecimenPreviewHtml,
  buildSpecimenPreviewHtml,
  createCustomLibrary,
  DEFAULT_PROTOTYPE_LIBRARY,
  DEFAULT_PROTOTYPE_LIBRARY_ID,
  DENSITY_LABEL_KEYS,
  deleteCustomLibrary,
  duplicatePrototypeLibrary,
  effectivePreviewHtml,
  generateQuickTokensCss,
  LEGACY_LIBRARY_ID_ALIASES,
  librarySwatches,
  loadPrototypeLibraryState,
  parseLibraryPackJson,
  PROTOTYPE_DEFAULT_LIBRARY_STORAGE_KEY,
  PROTOTYPE_LIBRARIES_STORAGE_KEY,
  resolvePrototypeLibrary,
  saveCustomLibraries,
  serializeLibraryPack,
  setDefaultPrototypeLibraryId,
  SHARED_MINI_SPECIMEN_BASE_CSS,
  SHARED_SPECIMEN_BASE_CSS,
  updateCustomLibrary,
  type LibraryStorage,
} from '../src/prototype/libraries.ts'
import {
  buildPortalChunkPrompt,
  buildPortalShellPrompt,
  buildPrototypePrompt,
  buildProjectPrototypeRegeneratePrompt,
  scopeDesignSystemCss,
} from '../src/prototype/prompt.ts'

const REQUIRED_TOKENS = [
  '--bg-canvas',
  '--bg-surface',
  '--fg',
  '--fg-muted',
  '--border',
  '--accent',
  '--accent-soft',
  '--success',
  '--success-soft',
  '--warning',
  '--warning-soft',
  '--danger',
  '--danger-soft',
  '--radius-card',
  '--radius-control',
  '--control-h',
  '--shadow-card',
  '--font-ui',
  '--font-mono',
]

/** 取 tokens.css 里的亮色与暗色两段。 */
function themeBlocks(css: string): { readonly root: string; readonly dark: string } {
  const root = /:root\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
  const dark = /\[data-theme="dark"\]\s*\{([\s\S]*?)\}/.exec(css)?.[1] ?? ''
  return { root, dark }
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  localStorage.clear()
})

describe('内置 11 套设计系统', () => {
  it('默认库是 modern-glass，11 套顺序稳定且都是内置库', () => {
    expect(DEFAULT_PROTOTYPE_LIBRARY_ID).toBe('modern-glass')
    expect(DEFAULT_PROTOTYPE_LIBRARY.id).toBe('modern-glass')
    expect(BUILTIN_PROTOTYPE_LIBRARIES.map(lib => lib.id)).toEqual([
      'modern-glass',
      'crisp-compact',
      'minimal-linear',
      'soft-card',
      'retro-winform',
      'pixel-8bit',
      'rpg-fantasy',
      'bento-pro',
      'fintech-trust',
      'warm-editorial',
      'cyber-dashboard',
    ])
    expect(BUILTIN_PROTOTYPE_LIBRARIES).toHaveLength(11)
    for (const lib of BUILTIN_PROTOTYPE_LIBRARIES) {
      expect(lib.builtin).toBe(true)
      expect(lib.name.trim().length).toBeGreaterThan(0)
      expect(lib.summary.trim().length).toBeGreaterThan(0)
      expect(lib.palette.length).toBeGreaterThanOrEqual(4)
      expect(lib.designTokens).toBe(lib.tokensCss)
      expect(lib.componentGuidelines).toBe(lib.designSpec)
      expect(lib.designTokens.trim().length).toBeGreaterThan(200)
      expect(lib.componentGuidelines.trim().length).toBeGreaterThan(200)
    }
  })

  it('每套库同时提供亮色与暗色令牌，并覆盖全部核心变量', () => {
    for (const lib of BUILTIN_PROTOTYPE_LIBRARIES) {
      expect(lib.tokensCss).toContain(':root')
      expect(lib.tokensCss).toContain('[data-theme="dark"]')
      const blocks = themeBlocks(lib.tokensCss)
      expect(blocks.root.length).toBeGreaterThan(100)
      expect(blocks.dark.length).toBeGreaterThan(100)
      for (const token of REQUIRED_TOKENS) {
        expect(lib.tokensCss, `${lib.id} 缺少 ${token}`).toContain(token)
      }
      for (const token of ['--bg-canvas', '--bg-surface', '--fg', '--fg-muted', '--border', '--accent', '--success', '--warning', '--danger']) {
        expect(blocks.dark, `${lib.id} 的暗色块缺少 ${token}`).toContain(token)
      }
      expect(lib.designSpec).toContain('## 设计原则与定位')
      expect(lib.designSpec).toContain('### 语义层级')
      expect(lib.designSpec).toContain('### 尺寸')
      expect(lib.designSpec).toContain('### 状态')
      expect(lib.designSpec).toContain('### Do')
      expect(lib.designSpec).toContain("### Don't")
    }
  })

  it('新增 4 套商用风格亮暗核心变量齐全、无外链且通过云端校验', () => {
    const addedIds = ['bento-pro', 'fintech-trust', 'warm-editorial', 'cyber-dashboard']
    const coreTokens = ['--bg-canvas', '--bg-surface', '--accent', '--radius-card']
    for (const id of addedIds) {
      const library = BUILTIN_PROTOTYPE_LIBRARIES.find(lib => lib.id === id)
      expect(library, `缺少内置风格 ${id}`).toBeDefined()
      if (library === undefined) continue
      expect(library.builtin).toBe(true)
      const blocks = themeBlocks(library.tokensCss)
      for (const token of coreTokens) {
        expect(blocks.root, `${id} 的亮色块缺少 ${token}`).toContain(token)
        expect(blocks.dark, `${id} 的暗色块缺少 ${token}`).toContain(token)
      }
      expect(library.tokensCss).not.toMatch(/https?:\/\//u)
      expect(library.baseCss).not.toMatch(/https?:\/\//u)
      expect(library.palette.length).toBeGreaterThanOrEqual(5)
      expect(validateDesignLibraryForCloud(library)).toBeUndefined()
      const html = buildSpecimenPreviewHtml(library, 'dark')
      expect(html).not.toMatch(/<script\b/iu)
      expect(html).not.toMatch(/https?:\/\//iu)
      expect(html).toContain('data-theme="dark"')
    }
  })

  it('11 套内置风格全部通过云端发布校验', () => {
    for (const library of BUILTIN_PROTOTYPE_LIBRARIES) {
      expect(validateDesignLibraryForCloud(library), `${library.id} 未通过云端校验`).toBeUndefined()
    }
  })

  it('每套库都有密度与适用场景词典键，且都能取到文案', () => {
    for (const lib of BUILTIN_PROTOTYPE_LIBRARIES) {
      expect(DENSITY_LABEL_KEYS).toContain(lib.densityLabel)
      expect(translate('zh', lib.densityLabel).trim()).not.toBe('')
      expect(translate('en', lib.densityLabel).trim()).not.toBe('')
      expect(lib.suitability.bestFor).toHaveLength(3)
      expect(lib.suitability.avoidFor).toHaveLength(2)
      for (const key of [...lib.suitability.bestFor, ...lib.suitability.avoidFor]) {
        expect(translate('zh', key)).not.toBe(key)
        expect(translate('en', key)).not.toBe(key)
      }
    }
  })

  it('soft-card 不再锁定 390px 视口', () => {
    const soft = BUILTIN_PROTOTYPE_LIBRARIES.find(lib => lib.id === 'soft-card')
    expect(soft).toBeDefined()
    expect(soft?.tokensCss).not.toContain('390px')
    expect(soft?.baseCss).not.toContain('390px')
    expect(buildSpecimenPreviewHtml(soft ?? DEFAULT_PROTOTYPE_LIBRARY, 'light')).not.toContain('390px')
  })

  it('previewHtml 是零脚本、零外链的统一展板', () => {
    for (const lib of BUILTIN_PROTOTYPE_LIBRARIES) {
      const html = lib.previewHtml
      expect(html.toLowerCase()).toContain('<!doctype html>')
      expect(html).toContain('data-theme="light"')
      expect(html).not.toMatch(/<script\b/i)
      expect(html).not.toMatch(/\bon[a-z]+\s*=/i)
      expect(html).not.toMatch(/javascript:/i)
      expect(html).not.toMatch(/https?:\/\//i)
      const doc = new DOMParser().parseFromString(html, 'text/html')
      expect(doc.querySelectorAll('.ui-card').length).toBe(10)
      expect(doc.querySelector('.ui-btn-primary')).not.toBeNull()
      expect(doc.querySelector('.ui-chip-success')).not.toBeNull()
      expect(doc.querySelector('input.ui-input')).not.toBeNull()
      expect(doc.querySelector('.ui-switch')).not.toBeNull()
      expect(doc.querySelector('.ui-progress')).not.toBeNull()
      expect(doc.querySelector('.ui-alert')).not.toBeNull()
      expect(doc.querySelector('table.ui-table')).not.toBeNull()
    }
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('white-space: nowrap;')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('flex-shrink: 0;')
    // 原型内滚动条：横向不溢出，4px 细条默认透明，悬停或滚动时才轻显。
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('html, body { overflow-x: hidden; }')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('::-webkit-scrollbar { width: 4px; height: 4px; }')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('::-webkit-scrollbar-thumb { background: transparent;')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('scrollbar-width: thin; scrollbar-color: transparent transparent;')
    // Loading 与空状态语义类：骨架屏、按钮内联 spinner、空状态都复用同一套令牌。
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('@keyframes lcoder-shimmer')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('@keyframes lcoder-spin')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('.skeleton {')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('animation: lcoder-shimmer 1.4s linear infinite;')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('.spinner {')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('animation: lcoder-spin 0.7s linear infinite;')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('.empty-state {')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('.empty-icon {')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('background: var(--accent-soft);')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('border-radius: var(--radius-card);')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('color: var(--fg-muted);')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('@media (prefers-reduced-motion: reduce)')
  })
})

describe('统一组件展板与主题', () => {
  it('按主题设置 data-theme 并注入 tokens + 基础层 + 风格增强', () => {
    const liquid = BUILTIN_PROTOTYPE_LIBRARIES[0]
    expect(liquid).toBeDefined()
    if (liquid === undefined) return
    const light = buildSpecimenPreviewHtml(liquid, 'light')
    const dark = buildSpecimenPreviewHtml(liquid, 'dark')
    expect(light).toContain('data-theme="light"')
    expect(dark).toContain('data-theme="dark"')
    expect(light).toContain(liquid.tokensCss)
    expect(light).toContain(SHARED_SPECIMEN_BASE_CSS)
    expect(light).toContain(liquid.baseCss)
    expect(dark).toContain(liquid.tokensCss)
    expect(dark).toContain('#090b10')
    expect(light).toContain('linear-gradient(135deg, #f3f6fc')
  })
})

describe('企业级组件矩阵与实时主题色', () => {
  it('10 块组件卡片覆盖全部语义类名，并复用既有异步状态类', () => {
    const library = BUILTIN_PROTOTYPE_LIBRARIES[0]
    if (library === undefined) throw new Error('缺少内置库')
    const html = buildSpecimenPreviewHtml(library, 'light')
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect(doc.querySelectorAll('.ui-card')).toHaveLength(10)
    // 表格、浮层与轮播块跨列，其余两列自适应。
    expect(doc.querySelectorAll('.ui-card.spec-full')).toHaveLength(3)
    const selectors = [
      '.specimen-select',
      '.specimen-menu',
      '.specimen-menu-item.is-active',
      '.specimen-multiselect',
      '.specimen-date',
      '.specimen-calendar',
      '.specimen-cal-day.is-today',
      '.specimen-cal-day.is-range',
      '.specimen-cal-day.is-selected',
      '.specimen-slider',
      '.specimen-check',
      '.specimen-radio',
      '.specimen-stepper',
      '.specimen-tabs',
      '.specimen-breadcrumb',
      '.specimen-steps',
      '.specimen-pagination',
      '.specimen-modal',
      '.specimen-sheet',
      '.specimen-toast',
      '.specimen-popconfirm',
      '.specimen-alert.is-info',
      '.specimen-alert.is-success',
      '.specimen-alert.is-warning',
      '.specimen-alert.is-danger',
      '.specimen-upload',
      '.specimen-avatars',
      '.specimen-rating',
      '.specimen-badge',
      '.specimen-kpi',
      '.specimen-timeline',
      '.specimen-accordion',
      '.specimen-tree',
      '.skeleton',
      '.spinner',
      '.empty-state',
      '.empty-icon',
      '.ui-btn-primary',
      '.ui-chip-success',
      'input.ui-input',
      '.ui-switch',
      '.ui-progress',
      '.ui-alert',
      'table.ui-table',
      '.ui-carousel',
      '.ui-carousel-track',
      '.ui-carousel-slide.s0',
      '.ui-carousel-arrow',
      '.ui-carousel-dot.active',
      '.ui-stepper',
      '.ui-step.done',
      '.ui-step.active',
      '.ui-step-line',
      '.ui-kpi',
      '.ui-empty',
      '.ui-empty-ico',
      '.ui-empty-title',
      '.ui-empty-sub',
    ]
    for (const selector of selectors) {
      expect(doc.querySelector(selector), `展板缺少 ${selector}`).not.toBeNull()
    }
    for (const rule of [
      '.specimen-select {',
      '.specimen-menu-item.is-active {',
      '.specimen-multiselect {',
      '.specimen-cal-day.is-selected {',
      '.specimen-slider {',
      '.specimen-check,',
      '.specimen-stepper {',
      '.specimen-tabs {',
      '.specimen-pagination {',
      '.specimen-modal {',
      '.specimen-sheet {',
      '.specimen-toast {',
      '.specimen-popconfirm {',
      '.specimen-alert.is-info {',
      '.specimen-alert.is-danger {',
      '.specimen-upload {',
      '.specimen-avatar {',
      '.specimen-rating {',
      '.specimen-badge {',
      '.specimen-kpi {',
      '.specimen-timeline {',
      '.specimen-accordion {',
      '.specimen-tree {',
      '.ui-carousel {',
      '.ui-carousel-track {',
      '.ui-carousel-arrow {',
      '.ui-carousel-dot {',
      '.ui-stepper {',
      '.ui-step-num {',
      '.ui-step-line {',
      '.ui-empty {',
      '.ui-empty-ico {',
      '.ui-empty-title {',
    ]) {
      expect(SHARED_SPECIMEN_BASE_CSS, `基础层缺少 ${rule}`).toContain(rule)
    }
    // 新语义类同样只消费令牌，保持明暗自适应。
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('var(--radius-control)')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('var(--shadow-card)')
    // UI/UX 底线：44px 箭头热区、焦点环、减弱动画与等宽数字。
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('width: 44px;')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('outline: 2px solid var(--accent);')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('outline-offset: 2px;')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('transition-duration: 0.01ms !important;')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('.ui-btn-primary { min-height: 44px; }')
    expect(SHARED_SPECIMEN_BASE_CSS).toContain('font-variant-numeric: tabular-nums;')
  })

  it('accentOverride 覆写亮暗主色与柔光，非法值被忽略', () => {
    const library = BUILTIN_PROTOTYPE_LIBRARIES.find(lib => lib.id === 'modern-glass')
    if (library === undefined) throw new Error('缺少 modern-glass')
    const plain = buildSpecimenPreviewHtml(library, 'light')
    for (const theme of ['light', 'dark'] as const) {
      const html = buildSpecimenPreviewHtml(library, theme, '#E1251B')
      expect(html).toContain('data-theme="' + theme + '"')
      expect(html).toContain(':root, [data-theme="dark"] {')
      expect(html).toContain('--accent: #E1251B;')
      expect(html).toContain('--accent-soft: color-mix(in srgb, #E1251B 14%, transparent);')
      // 覆写追加在 tokens 与 baseCss 之后，确保同优先级下后写生效。
      expect(html.indexOf('--accent: #E1251B;')).toBeGreaterThan(html.indexOf(library.tokensCss.trim()))
      expect(html.lastIndexOf('</style>')).toBeGreaterThan(html.indexOf('--accent: #E1251B;'))
    }
    for (const bad of ['red', '#12345', '#GGGGGG', ' #006FEE', '#006FEE;--x:1', '']) {
      expect(buildSpecimenPreviewHtml(library, 'light', bad)).toBe(plain)
    }
  })
})

describe('设计系统包四文件与规范包往返', () => {
  it('输出 tokens.css、base.css、DESIGN.md、manifest.json', () => {
    const crisp = BUILTIN_PROTOTYPE_LIBRARIES[1]
    expect(crisp).toBeDefined()
    if (crisp === undefined) return
    const files = buildDesignSystemFiles(crisp)
    expect(Object.keys(files).sort()).toEqual(['DESIGN.md', 'base.css', 'manifest.json', 'tokens.css'])
    expect(files['tokens.css']).toBe(crisp.tokensCss)
    expect(files['DESIGN.md']).toBe(crisp.designSpec)
    expect(files['base.css']).toContain(SHARED_SPECIMEN_BASE_CSS)
    expect(files['base.css']).toContain(crisp.baseCss)
    const manifest: unknown = JSON.parse(files['manifest.json'])
    expect(manifest).toMatchObject({
      id: 'crisp-compact',
      name: crisp.name,
      version: 1,
      density: crisp.densityLabel,
      files: ['tokens.css', 'base.css', 'DESIGN.md', 'manifest.json'],
    })
    // 页面落盘设计系统时把该端设备形态一起写进 manifest，研发阶段据此识别形态。
    const mobileFiles = buildDesignSystemFiles(crisp, 'mobile')
    expect(JSON.parse(mobileFiles['manifest.json'])).toMatchObject({ device: 'mobile' })
  })

  it('serializeLibraryPack 与 parseLibraryPackJson 可无损往返', () => {
    const rpg = BUILTIN_PROTOTYPE_LIBRARIES[6]
    expect(rpg).toBeDefined()
    if (rpg === undefined) return
    const raw = serializeLibraryPack(rpg)
    const draft = parseLibraryPackJson(raw)
    expect(draft.name).toBe(rpg.name)
    expect(draft.summary).toBe(rpg.summary)
    expect(draft.palette).toEqual([...rpg.palette])
    expect(draft.tokensCss).toBe(rpg.tokensCss)
    expect(draft.baseCss).toBe(rpg.baseCss)
    expect(draft.designSpec).toBe(rpg.designSpec)
    expect(draft.densityLabel).toBe(rpg.densityLabel)
    expect(draft.suitability).toEqual({
      bestFor: [...rpg.suitability.bestFor],
      avoidFor: [...rpg.suitability.avoidFor],
    })
  })

  it('非法规范包给出清晰错误', () => {
    expect(() => parseLibraryPackJson('{broken')).toThrow(/不是合法的 JSON/)
    expect(() => parseLibraryPackJson('[]')).toThrow(/JSON 对象/)
    expect(() => parseLibraryPackJson(JSON.stringify({ format: 'other', library: {} }))).toThrow(/格式标识/)
    expect(() => parseLibraryPackJson(JSON.stringify({ library: { tokensCss: ':root{}', designSpec: '# x' } }))).toThrow(/名称/)
    expect(() => parseLibraryPackJson(JSON.stringify({ library: { name: '空令牌', tokensCss: '   ', designSpec: '# x' } }))).toThrow(/tokens\.css/)
    expect(() => parseLibraryPackJson(JSON.stringify({ library: { name: '空契约', tokensCss: ':root{}', designSpec: ' ' } }))).toThrow(/DESIGN\.md/)
    expect(() => parseLibraryPackJson(JSON.stringify({ library: { name: '类型错', tokensCss: ':root{}', designSpec: '# x', baseCss: 1 } }))).toThrow(/base\.css/)
  })
})

describe('快速微调令牌', () => {
  it('只替换主色、圆角与控件高度，两段主题同时生效', () => {
    const base = BUILTIN_PROTOTYPE_LIBRARIES[0]
    expect(base).toBeDefined()
    if (base === undefined) return
    const next = generateQuickTokensCss(base, {
      accent: '#E1251B',
      radius: '4px',
      controlHeight: '44px',
    })
    expect(next).not.toBe(base.tokensCss)
    expect(next).toContain('--accent: #E1251B;')
    expect(next).not.toContain('--accent: #006fee;')
    expect(next).not.toContain('--accent: #338ef7;')
    expect(next).toContain('--radius-card: 4px;')
    expect(next).toContain('--radius-control: 4px;')
    expect(next).toContain('--control-h: 44px;')
    // 其它令牌保持不变。
    expect(next).toContain('--success: #17c964;')
    expect(next).toContain('--success: #45d483;')
    const blocks = themeBlocks(next)
    expect(blocks.root).toContain('--accent: #E1251B;')
    expect(blocks.dark).toContain('--accent: #E1251B;')
  })
})

describe('localStorage 读写与旧标识解析', () => {
  it('旧默认库标识经别名解析成当前标识', () => {
    expect(LEGACY_LIBRARY_ID_ALIASES['heroui-glass']).toBe('modern-glass')
    expect(LEGACY_LIBRARY_ID_ALIASES['enterprise-admin']).toBe('crisp-compact')
    expect(LEGACY_LIBRARY_ID_ALIASES['mobile-card']).toBe('soft-card')

    localStorage.setItem(PROTOTYPE_DEFAULT_LIBRARY_STORAGE_KEY, 'heroui-glass')
    expect(loadPrototypeLibraryState().defaultLibraryId).toBe('modern-glass')
    expect(resolvePrototypeLibrary('heroui-glass').id).toBe('modern-glass')

    expect(setDefaultPrototypeLibraryId('enterprise-admin')).toBe('crisp-compact')
    expect(resolvePrototypeLibrary('mobile-card').id).toBe('soft-card')
  })

  it('损坏 JSON、非数组或残缺字段时容错并过滤脏条目', () => {
    localStorage.setItem(PROTOTYPE_LIBRARIES_STORAGE_KEY, '{broken-json')
    localStorage.setItem(PROTOTYPE_DEFAULT_LIBRARY_STORAGE_KEY, 'unknown-id')

    const fromBroken = loadPrototypeLibraryState()
    expect(fromBroken.customLibraries).toEqual([])
    expect(fromBroken.libraries).toHaveLength(11)
    expect(fromBroken.defaultLibraryId).toBe('modern-glass')

    localStorage.setItem(PROTOTYPE_LIBRARIES_STORAGE_KEY, JSON.stringify([
      null,
      123,
      { id: 'modern-glass', name: '冒充内置', tokensCss: ':root{}', designSpec: '# x' },
      { id: 'missing-fields', name: '缺字段' },
      {
        id: 'custom-valid',
        name: '金融蓝白',
        summary: '稳健控制台',
        tags: ['后台', 42, '  表格  '],
        builtin: true,
        palette: ['#1D4ED8', '#FFFFFF'],
        tokensCss: ':root { --accent: #1d4ed8; }\n[data-theme="dark"] { --accent: #3b82f6; }',
        baseCss: '',
        designSpec: '# 金融蓝白\n\n## 设计原则与定位\n稳健。',
        densityLabel: 'library.density.compact',
        suitability: { bestFor: ['protoLib.builtin.crisp-compact.best1'], avoidFor: [] },
      },
      {
        id: 'custom-valid',
        name: '重复 ID 应被忽略',
        summary: '',
        tags: [],
        builtin: false,
        palette: [],
        tokensCss: ':root{}',
        designSpec: '# x',
      },
    ]))

    const filtered = loadPrototypeLibraryState()
    expect(filtered.customLibraries).toHaveLength(1)
    expect(filtered.customLibraries[0]).toMatchObject({
      id: 'custom-valid',
      name: '金融蓝白',
      builtin: false,
      tags: ['后台', '表格'],
      densityLabel: 'library.density.compact',
    })
    expect(filtered.customLibraries[0]?.designTokens).toBe(filtered.customLibraries[0]?.tokensCss)
    expect(filtered.customLibraries[0]?.componentGuidelines).toBe(filtered.customLibraries[0]?.designSpec)
  })

  it('旧版自定义库只有文本 Token 时迁出可执行的 CSS 与 DESIGN.md', () => {
    localStorage.setItem(PROTOTYPE_LIBRARIES_STORAGE_KEY, JSON.stringify([
      {
        id: 'legacy-custom',
        name: '旧版医疗绿',
        summary: '旧数据',
        tags: ['医疗'],
        palette: ['#059669'],
        designTokens: 'primary: #059669; radius: 10px',
        componentGuidelines: '1. 顶部使用浅绿状态条',
        previewHtml: '',
      },
    ]))
    const state = loadPrototypeLibraryState()
    const migrated = state.customLibraries[0]
    expect(migrated).toBeDefined()
    expect(migrated?.tokensCss).toContain(':root')
    expect(migrated?.tokensCss).toContain('[data-theme="dark"]')
    expect(migrated?.designSpec).toContain('顶部使用浅绿状态条')
    expect(migrated?.previewHtml).toContain('ui-btn-primary')
  })

  it('底层存储抛异常时安全回退到内置默认状态', () => {
    const throwingStore: LibraryStorage = {
      getItem: () => { throw new Error('SecurityError') },
      setItem: () => { throw new Error('QuotaExceededError') },
    }
    const state = loadPrototypeLibraryState(throwingStore)
    expect(state.libraries).toHaveLength(11)
    expect(state.defaultLibraryId).toBe('modern-glass')
    expect(() => saveCustomLibraries([], throwingStore)).not.toThrow()
    expect(setDefaultPrototypeLibraryId('crisp-compact', throwingStore)).toBe('crisp-compact')
  })
})

describe('自定义库增删改复制与默认库切换', () => {
  it('支持新建、复制、编辑、切换默认与删除，并保护内置库不可删除', () => {
    const source = BUILTIN_PROTOTYPE_LIBRARIES[1]
    expect(source).toBeDefined()
    if (source === undefined) return
    const { created } = createCustomLibrary({
      name: '医疗浅绿风',
      summary: '诊所工作站',
      tags: ['医疗', '表单'],
      palette: ['#059669', '#ECFDF5', '#064E3B'],
      tokensCss: generateQuickTokensCss(source, { accent: '#059669', radius: '10px', controlHeight: '36px' }),
      baseCss: source.baseCss,
      designSpec: source.designSpec,
      densityLabel: source.densityLabel,
      suitability: source.suitability,
    })
    expect(created.builtin).toBe(false)
    expect(created.tokensCss).toContain('--accent: #059669;')
    expect(effectivePreviewHtml(created)).not.toMatch(/<script\b/i)
    expect(effectivePreviewHtml(created)).toContain('ui-btn-primary')

    const duplicated = duplicatePrototypeLibrary(source, '企业中后台副本')
    expect(duplicated.created.builtin).toBe(false)
    expect(duplicated.created.designTokens).toBe(source.designTokens)

    const updated = updateCustomLibrary(created.id, {
      name: '医疗浅绿 V2',
      summary: '升级版诊所工作站',
      tags: ['医疗'],
      palette: ['#10B981', '#FFFFFF'],
      tokensCss: generateQuickTokensCss(source, { accent: '#10B981', radius: '12px', controlHeight: '36px' }),
      baseCss: source.baseCss,
      designSpec: source.designSpec,
      densityLabel: 'library.density.balanced',
      suitability: source.suitability,
    })
    expect(resolvePrototypeLibrary(created.id, updated).name).toBe('医疗浅绿 V2')

    const switched = setDefaultPrototypeLibraryId(created.id)
    expect(switched).toBe(created.id)
    expect(loadPrototypeLibraryState().defaultLibraryId).toBe(created.id)

    // 删除内置库无效
    const afterDeleteBuiltin = deleteCustomLibrary('crisp-compact')
    expect(afterDeleteBuiltin.libraries.some(lib => lib.id === 'crisp-compact')).toBe(true)

    // 删除当前默认自定义库后自动回退到 modern-glass
    const afterDeleteCustom = deleteCustomLibrary(created.id)
    expect(afterDeleteCustom.libraries.some(lib => lib.id === created.id)).toBe(false)
    expect(afterDeleteCustom.defaultLibraryId).toBe('modern-glass')
  })
})

describe('buildPrototypePrompt 素材库注入与向后兼容', () => {
  it('未传 library 时向后兼容默认注入 modern-glass 规范', () => {
    const prompt = buildPrototypePrompt({
      requirementId: 'REQ-01',
      requirementTitle: '工作台首页',
      requirementText: '需要展示指标卡与任务表格。',
      summary: undefined,
      refs: [],
    })
    expect(prompt).toContain(DEFAULT_PROTOTYPE_LIBRARY.name)
    expect(prompt).toContain(DEFAULT_PROTOTYPE_LIBRARY.designTokens)
    expect(prompt).toContain('prototype_draft')
    expect(prompt).toContain('自包含内联 `<script>`')
  })

  it('传入指定素材库时将名称、Tokens 与组件规范写入提示词，patch 模式同样携带 Token 约束', () => {
    const enterprise = BUILTIN_PROTOTYPE_LIBRARIES[1]
    expect(enterprise).toBeDefined()
    if (enterprise === undefined) return
    const fullPrompt = buildPrototypePrompt({
      requirementId: 'REQ-02',
      requirementTitle: '采购台账',
      requirementText: '筛选表单与审批表格。',
      summary: undefined,
      refs: [],
      library: enterprise,
    })
    expect(fullPrompt).toContain(enterprise.name)
    expect(fullPrompt).toContain(enterprise.designTokens)
    expect(fullPrompt).toContain(enterprise.componentGuidelines)
    expect(fullPrompt).toContain('prototype_draft')

    const patchPrompt = buildPrototypePrompt({
      requirementId: 'REQ-02',
      requirementTitle: '采购台账',
      requirementText: '筛选表单与审批表格。',
      summary: undefined,
      refs: [],
      library: enterprise,
      patch: {
        domPath: 'body > main > button',
        html: '<button>审批</button>',
        css: 'color: #fff',
        instruction: '改为企业蓝主按钮',
      },
    })
    expect(patchPrompt).toContain(enterprise.name)
    expect(patchPrompt).toContain(enterprise.designTokens)
    expect(patchPrompt).toContain('prototype_patch')
    expect(patchPrompt).not.toContain('prototype_draft')
  })
})

describe('单端与双端提示词的作用域 CSS 注入', () => {
  const softCard = BUILTIN_PROTOTYPE_LIBRARIES.find(library => library.id === 'soft-card')
  const crispCompact = BUILTIN_PROTOTYPE_LIBRARIES.find(library => library.id === 'crisp-compact')

  it('单端把令牌、统一基础层与风格增强原样内联，并要求复用变量与 .ui-* 类', () => {
    if (softCard === undefined) throw new Error('缺少 soft-card')
    const prompt = buildPrototypePrompt({
      requirementId: 'REQ-01',
      requirementTitle: '商城首页',
      requirementText: '商品列表与下单。',
      summary: undefined,
      refs: [],
      portals: [{
        portal: 'single',
        library: softCard,
        scene: '商城/零售',
        device: 'mobile',
        darkTheme: true,
      }],
    })
    expect(prompt).toContain(softCard.tokensCss.trim())
    expect(prompt).toContain(SHARED_SPECIMEN_BASE_CSS.trim())
    expect(prompt).toContain(softCard.baseCss.trim())
    expect(prompt).toContain('必用基础样式块')
    expect(prompt).toContain('.ui-card')
    expect(prompt).toContain('禁止覆盖主色')
    expect(prompt).toContain('.spec/design-system/')
    expect(prompt).not.toContain('#portal-user')
    // 旧提示词里的固定行数限制不再存在。
    expect(prompt).not.toContain('250–450')
  })

  it('双端各自包裹 .portal-user 与 .portal-admin，并要求双视图、切换消息与共享数据', () => {
    if (softCard === undefined || crispCompact === undefined) throw new Error('缺少内置库')
    const prompt = buildProjectPrototypeRegeneratePrompt({
      mode: 'all',
      requirements: [{ id: 'REQ-01', title: '商城', state: '已确认', text: '商品与订单。' }],
      portals: [
        {
          portal: 'user',
          library: softCard,
          scene: '商城/零售',
          device: 'mobile',
          darkTheme: true,
        },
        {
          portal: 'admin',
          library: crispCompact,
          scene: '管理后台',
          device: 'desktop',
          darkTheme: true,
        },
      ],
    })
    expect(prompt).toContain('必用基础样式块 · 用户端 · 柔和卡片（作用域 .portal-user）')
    expect(prompt).toContain('必用基础样式块 · 管理端 · 经典规整（作用域 .portal-admin）')
    expect(prompt).toContain('.portal-user .ui-card')
    expect(prompt).toContain('.portal-admin .ui-card')
    expect(prompt).toContain('.portal-user {')
    expect(prompt).toContain('.portal-admin {')
    expect(prompt).toContain('#portal-user')
    expect(prompt).toContain('#portal-admin')
    expect(prompt).toContain('switch-portal')
    expect(prompt).toContain('同一份内存业务数据')
    expect(prompt).toContain('[data-theme="dark"]')
    expect(prompt).toContain('set-theme')
    expect(prompt).toContain('[hidden] { display: none !important; }')
    expect(prompt).toContain('window.self !== window.top')
    expect(prompt).toContain('data-lcoder-standalone-only')
    expect(prompt).toContain('position: fixed')
    expect(prompt).toContain('底部固定 4 到 5 个等分 Tab')
    expect(prompt).toContain('登录态与退出入口')
    expect(prompt).toContain('内联 SVG')
    expect(prompt).toContain('Toast')
    expect(prompt).toContain('prototype_stage')
    expect(prompt).toContain('.spec/design-system/user/')
  })

  it('targetPortal 聚焦单端：只写该端、带 portal 落盘指令，且不要求手写切换条', () => {
    if (softCard === undefined || crispCompact === undefined) throw new Error('缺少内置库')
    const prompt = buildProjectPrototypeRegeneratePrompt({
      mode: 'all',
      requirements: [{ id: 'REQ-01', title: '商城', state: '已确认', text: '商品与订单。' }],
      portals: [
        {
          portal: 'user',
          library: softCard,
          scene: '商城/零售',
          device: 'mobile',
          darkTheme: true,
        },
        {
          portal: 'admin',
          library: crispCompact,
          scene: '管理后台',
          device: 'desktop',
          darkTheme: true,
        },
      ],
      targetPortal: 'user',
    })
    expect(prompt).toContain('必用基础样式块 · 用户端 · 柔和卡片')
    expect(prompt).not.toContain('（作用域 .portal-user）')
    expect(prompt).not.toContain('经典规整')
    expect(prompt).toContain('宿主装配时会统一加上 `.portal-user` 作用域')
    expect(prompt).toContain('只专注编写用户端的完整页面')
    expect(prompt).toContain('登录、改密、找回密码、验证码')
    expect(prompt).toContain("portal 填 'user'")
    expect(prompt).toContain('不要手写消息监听')
    expect(prompt).toContain('window.__lcoderToast')
    expect(prompt).toContain('宿主会把这一端包进对应端容器')
    expect(prompt).not.toContain('宿主消息协议照抄')
    expect(prompt).not.toContain('同一份内存业务数据')
    expect(prompt).not.toContain('<div id="portal-user"')
    expect(prompt).not.toContain('<div id="portal-admin"')
    expect(prompt).toContain('.spec/design-system/user/')
  })

  it('scopeDesignSystemCss 把 :root / body 映射到作用域、暗夜选择器加祖先、@media 递归处理', () => {
    const scoped = scopeDesignSystemCss(
      ':root { --accent: #006fee; }\nbody { margin: 0; }\n.ui-card { color: var(--fg); }\n[data-theme="dark"] { --accent: #338ef7; }\n[data-theme="dark"] .ui-card { color: #fff; }\n@media (max-width: 768px) { .ui-card { padding: 8px; } }',
      '.portal-user',
    )
    expect(scoped).toContain('.portal-user { --accent: #006fee; }')
    expect(scoped).toContain('.portal-user { margin: 0; }')
    expect(scoped).toContain('.portal-user .ui-card { color: var(--fg); }')
    expect(scoped).toContain('[data-theme="dark"] .portal-user { --accent: #338ef7; }')
    expect(scoped).toContain('[data-theme="dark"] .portal-user .ui-card { color: #fff; }')
    expect(scoped).toContain('@media (max-width: 768px) {.portal-user .ui-card { padding: 8px; }}')
  })

  it('明确取消暗夜时不再要求暗夜主题', () => {
    if (softCard === undefined) throw new Error('缺少 soft-card')
    const prompt = buildProjectPrototypeRegeneratePrompt({
      mode: 'single',
      requirement: { id: 'REQ-01', title: '商城', state: '草稿', text: '商品列表。' },
      portals: [{
        portal: 'single',
        library: softCard,
        scene: '商城/零售',
        device: 'mobile',
        darkTheme: false,
      }],
    })
    expect(prompt).not.toContain('set-theme')
  })

  it('双端各自注入设备形态与业务偏向，自适应文案覆盖桌面与手机', () => {
    if (softCard === undefined || crispCompact === undefined) throw new Error('缺少内置库')
    const prompt = buildProjectPrototypeRegeneratePrompt({
      mode: 'all',
      requirements: [{ id: 'REQ-01', title: '商城', state: '已确认', text: '商品与订单。' }],
      portals: [
        {
          portal: 'user',
          library: softCard,
          scene: '商城零售',
          device: 'responsive',
          darkTheme: true,
        },
        {
          portal: 'admin',
          library: crispCompact,
          scene: '企业后台',
          device: 'desktop',
          darkTheme: true,
        },
      ],
    })
    expect(prompt).toContain('业务偏向：商城零售\n设备形态：自适应（桌面与手机都要可用）')
    expect(prompt).toContain('业务偏向：企业后台\n设备形态：桌面端')
  })

  it('自定义业务偏向原文覆盖场景标签，并逐端注入手机端设备约束', () => {
    if (softCard === undefined) throw new Error('缺少 soft-card')
    const prompt = buildPrototypeProjectPromptForTest(softCard)
    expect(prompt).toContain('业务偏向：沉浸式叙事营销页')
    expect(prompt).not.toContain('业务偏向：商城零售')
    expect(prompt).toContain('设备形态：手机端')
  })

  it('按端分流：手机端要求底部 Tab 直达页面并禁止多列表格，桌面端只写宽屏约束', () => {    if (softCard === undefined) throw new Error('缺少 soft-card')
    const requirement = { id: 'REQ-01', title: '商城', state: '已确认', text: '商品与订单。' }
    const portalConfig = (device: 'mobile' | 'desktop') => ({
      portal: 'user' as const,
      library: softCard,
      scene: '商城零售',
      device,
      darkTheme: true,
    })
    const mobile = buildProjectPrototypeRegeneratePrompt({
      mode: 'single',
      requirement,
      portals: [portalConfig('mobile')],
    })
    expect(mobile).toContain('严禁用多列 `<table>`')
    expect(mobile).toContain('底部固定 4 到 5 个等分 Tab')
    expect(mobile).toContain('点击任意 Tab 立刻把主视图切到对应页面')
    expect(mobile).not.toContain('按不小于 1280px 的宽屏设计')

    const desktop = buildProjectPrototypeRegeneratePrompt({
      mode: 'single',
      requirement,
      portals: [portalConfig('desktop')],
    })
    expect(desktop).toContain('按不小于 1280px 的宽屏设计')
    expect(desktop).toContain('不渲染手机底栏导航')
    expect(desktop).not.toContain('底部固定 4 到 5 个等分 Tab')
    expect(desktop).not.toContain('点击任意 Tab 立刻把主视图切到对应页面')

    const shell = buildPortalShellPrompt('user', [], portalConfig('mobile'))
    expect(shell).toContain('底部固定 4 到 5 个等分 Tab')
    const desktopShell = buildPortalShellPrompt('user', [], portalConfig('desktop'))
    expect(desktopShell).toContain('按不小于 1280px 的宽屏设计')
    expect(desktopShell).not.toContain('底部固定 4 到 5 个等分 Tab')

    const chunk = buildPortalChunkPrompt('user', { chunkId: 'user-1', index: 1, total: 1 }, [], portalConfig('mobile'))
    expect(chunk).toContain('点击任意 Tab 立刻把主视图切到对应页面')
  })

  it('补齐缺失端时注入保留已存在端与共享内存数据的硬指令', () => {
    if (softCard === undefined || crispCompact === undefined) throw new Error('缺少内置库')
    const portals = [
      {
        portal: 'user' as const,
        library: softCard,
        scene: '商城零售',
        device: 'responsive' as const,
        darkTheme: true,
      },
      {
        portal: 'admin' as const,
        library: crispCompact,
        scene: '企业后台',
        device: 'desktop' as const,
        darkTheme: true,
      },
    ]
    const requirement = { id: 'REQ-01', title: '商城', state: '已确认', text: '商品与订单。' }
    const addAdmin = buildProjectPrototypeRegeneratePrompt({
      mode: 'incremental',
      requirement,
      currentHtml: '<div id="portal-user" class="portal-user"></div>',
      portals,
      supplement: { portal: 'admin' },
    })
    expect(addAdmin).toContain('现有原型只包含用户端')
    expect(addAdmin).toContain('只新增缺失的管理端')
    expect(addAdmin).toContain('保留已存在端')
    expect(addAdmin).toContain('共享内存数据')

    const addUser = buildProjectPrototypeRegeneratePrompt({
      mode: 'incremental',
      requirement,
      currentHtml: '<div id="portal-admin" class="portal-admin"></div>',
      portals,
      supplement: { portal: 'user' },
    })
    expect(addUser).toContain('现有原型只包含管理端')
    expect(addUser).toContain('只新增缺失的用户端')
    expect(addUser).toContain('保留已存在端')
    expect(addUser).toContain('共享内存数据')
  })
})

function buildPrototypeProjectPromptForTest(library: (typeof BUILTIN_PROTOTYPE_LIBRARIES)[number]): string {
  return buildProjectPrototypeRegeneratePrompt({
    mode: 'single',
    requirement: { id: 'REQ-01', title: '商城', state: '草稿', text: '商品列表。' },
    portals: [{
      portal: 'single',
      library,
      scene: '商城零售',
      businessStyle: '沉浸式叙事营销页',
      device: 'mobile',
      darkTheme: true,
    }],
  })
}

describe('精简组件预览与色点', () => {
  it('11 套内置库的精简预览只内联令牌与统一基础层，无外链、无脚本、禁止滚动', () => {
    for (const library of BUILTIN_PROTOTYPE_LIBRARIES) {
      const html = buildMiniSpecimenPreviewHtml(library, 'dark')
      expect(html).toContain(library.tokensCss.trim())
      expect(html).toContain(SHARED_MINI_SPECIMEN_BASE_CSS.trim())
      expect(html).toContain('data-theme="dark"')
      expect(html).toContain('html, body { height: 100%; overflow: hidden; }')
      expect(html).toContain('class="mini-btn mini-btn-primary"')
      expect(html).toContain('class="mini-table"')
      expect(html).not.toContain('http://')
      expect(html).not.toContain('https://')
      expect(html).not.toContain('<script')
    }
  })

  it('内置库取色板前 3 色；缺色板的自定义库从令牌解析强调色、前景与表面色', () => {
    const softCard = BUILTIN_PROTOTYPE_LIBRARIES.find(library => library.id === 'soft-card')
    if (softCard === undefined) throw new Error('缺少 soft-card')
    expect(librarySwatches(softCard)).toEqual(['#E1251B', '#F97316', '#F5F5F7'])

    const custom = {
      palette: [],
      tokensCss: ':root {\n  --accent: #123456;\n  --fg: #101010;\n  --bg-surface: #fefefe;\n}',
      baseCss: '',
    }
    expect(librarySwatches(custom)).toEqual(['#123456', '#101010', '#fefefe'])
  })
})

describe('手机端统一展板', () => {
  it('390px 手机画框内包含轮播、金刚区、筛选胶囊、双列商品卡、记录列表与 56px 底部导航', () => {
    const library = BUILTIN_PROTOTYPE_LIBRARIES[0]
    if (library === undefined) throw new Error('缺少内置库')
    const html = buildMobileSpecimenPreviewHtml(library, 'light')
    // 样式注入链与桌面展板一致：tokens + 共享基础层 + 风格增强。
    expect(html).toContain(library.tokensCss)
    expect(html).toContain(SHARED_SPECIMEN_BASE_CSS)
    expect(html).toContain(library.baseCss)
    expect(html).toContain('data-theme="light"')
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect(doc.querySelector('.specimen-phone')).not.toBeNull()
    expect(doc.querySelector('.specimen-phone-scroll .ui-carousel')).not.toBeNull()
    expect(doc.querySelectorAll('.ui-carousel-dots .ui-carousel-dot')).toHaveLength(3)
    expect(doc.querySelectorAll('.ui-icon-grid .ui-icon-tile')).toHaveLength(4)
    expect(doc.querySelectorAll('.ui-icon-grid .ui-icon-badge svg')).toHaveLength(4)
    expect(doc.querySelectorAll('.ui-subtabs .ui-subtab')).toHaveLength(4)
    expect(doc.querySelectorAll('.ui-card-grid-2 .ui-media-card')).toHaveLength(2)
    expect(doc.querySelectorAll('.ui-record-list .ui-record-card')).toHaveLength(2)
    expect(doc.querySelectorAll('.ui-record-card .ui-chip')).toHaveLength(2)
    const tabs = doc.querySelector('.specimen-phone-tabbar')
    expect(tabs).not.toBeNull()
    expect(tabs?.querySelectorAll('button')).toHaveLength(4)
    expect(tabs?.querySelectorAll('svg')).toHaveLength(4)
    // 画框与移动端尺寸约束写在内联 CSS。
    expect(html).toContain('width: 390px;')
    expect(html).toContain('flex: 0 0 56px;')
    expect(html).toContain('height: 44px;')
    expect(html).toContain('font-variant-numeric: tabular-nums;')
    expect(html).not.toMatch(/<script\b/iu)
    expect(html).not.toMatch(/https?:\/\//iu)
  })

  it('亮暗主题与主色覆写同步，非法主色被忽略', () => {
    const library = BUILTIN_PROTOTYPE_LIBRARIES[0]
    if (library === undefined) throw new Error('缺少内置库')
    const dark = buildMobileSpecimenPreviewHtml(library, 'dark')
    expect(dark).toContain('data-theme="dark"')
    expect(dark).not.toContain('data-theme="light"')
    const tinted = buildMobileSpecimenPreviewHtml(library, 'light', '#059669')
    expect(tinted).toContain('--accent: #059669;')
    expect(tinted).toContain('color-mix(in srgb, #059669 14%, transparent)')
    const invalid = buildMobileSpecimenPreviewHtml(library, 'light', 'green')
    expect(invalid).not.toContain('--accent: green;')
    expect(invalid).toBe(buildMobileSpecimenPreviewHtml(library, 'light'))
  })
})
