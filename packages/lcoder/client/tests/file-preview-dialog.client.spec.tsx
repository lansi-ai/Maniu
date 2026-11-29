// @vitest-environment jsdom
/** 共享文件预览：JSON 格式化着色、非法 JSON 降级、代码行号高亮与自动换行开关。 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { translate, type Translate } from '../src/locale.ts'
import { FilePreviewDialog } from '../src/markdown/file-preview-dialog.tsx'

const t: Translate = (key, params) => translate('zh', key, params)

let container: HTMLDivElement
let root: Root
let call: ReturnType<typeof vi.fn>
let text = ''

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve() })
}

async function render(path: string): Promise<void> {
  act(() => {
    root.render(<FilePreviewDialog t={t} sessionId="scope-session" path={path} onClose={() => {}} />)
  })
  await flush()
  await flush()
}

function tokensOf(kind: string): readonly string[] {
  return [...document.querySelectorAll(`.file-token-${kind}`)].map(node => node.textContent ?? '')
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true })
  text = ''
  call = vi.fn(async () => ({ ok: true, value: { text } }))
  Object.defineProperty(window, 'lcoder', { configurable: true, value: { call } })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  Reflect.deleteProperty(window, 'lcoder')
})

describe('FilePreviewDialog', () => {
  it('合法 JSON 格式化后着色键名、字符串、数字、布尔与 null', async () => {
    text = '{"name":"LCoder","count":3,"ok":true,"empty":null}'
    await render('reports/ledger.json')
    const code = document.querySelector('[data-testid="chat-file-code"]')
    expect(code?.getAttribute('data-language')).toBe('json')
    expect(tokensOf('key')).toEqual(['"name"', '"count"', '"ok"', '"empty"'])
    expect(tokensOf('string')).toEqual(['"LCoder"'])
    expect(tokensOf('number')).toEqual(['3'])
    expect(tokensOf('literal')).toEqual(['true', 'null'])
    expect(document.querySelector('[data-testid="file-preview-meta"]')?.textContent)
      .toBe('JSON · 6 行')
    expect(call).toHaveBeenCalledWith('workspaceFiles', 'read', expect.objectContaining({
      workspaceFileScopeId: 'scope-session',
      path: 'reports/ledger.json',
    }))
  })

  it('非法 JSON 原样降级展示，不抛错也不着色', async () => {
    text = '{"name": }'
    await render('broken.json')
    const fallback = document.querySelector('[data-testid="chat-file-code"]')
    expect(fallback?.getAttribute('data-json-invalid')).toBe('true')
    expect(fallback?.textContent).toContain('{"name": }')
    expect(container.querySelector('.file-token-key')).toBeNull()
  })

  it('TypeScript 与 YAML 都给行号并高亮关键字、注释与数字', async () => {
    text = 'const count = 1\n// note\nreturn count'
    await render('src/counter.ts')
    const numbers = [...document.querySelectorAll('.file-preview-line-no')].map(node => node.textContent)
    expect(numbers).toEqual(['1', '2', '3'])
    expect(tokensOf('keyword')).toEqual(['const', 'return'])
    expect(tokensOf('number')).toEqual(['1'])
    expect(tokensOf('comment')).toEqual(['// note'])

    text = 'name: demo\n# note\ncount: 3'
    await render('config/app.yml')
    expect(tokensOf('key')).toEqual(['name', 'count'])
    expect(tokensOf('comment')).toEqual(['# note'])
    expect(tokensOf('number')).toEqual(['3'])
  })

  it('自动换行默认开启，点击后在换行与横向滚动之间切换', async () => {
    text = 'const value = 1'
    await render('src/a.js')
    const code = document.querySelector('[data-testid="chat-file-code"]')
    expect(code?.getAttribute('data-wrap')).toBe('true')
    const toggle = document.querySelector<HTMLButtonElement>('[data-testid="file-preview-wrap"]')
    expect(toggle?.getAttribute('aria-pressed')).toBe('true')
    act(() => { toggle?.click() })
    const next = document.querySelector('[data-testid="chat-file-code"]')
    expect(next?.getAttribute('data-wrap')).toBe('false')
    expect(document.querySelector('[data-testid="file-preview-wrap"]')?.getAttribute('aria-pressed')).toBe('false')
  })

  it('保留 Markdown 渲染与关闭入口', async () => {
    text = '# 标题\n\n**正文**'
    await render('.spec/notes.md')
    const markdown = document.querySelector('[data-testid="chat-file-markdown"]')
    expect(markdown?.querySelector('strong')?.textContent).toBe('正文')
    expect(document.querySelector('[data-testid="doc-title"]')).toBeNull()
    expect(document.querySelector('[data-testid="chat-file-viewer-close"]')).not.toBeNull()
  })
})
