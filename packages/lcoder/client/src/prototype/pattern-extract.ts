/**
 * 从 Studio 暂存原型里抽取可复用的中性单页骨架。
 *
 * 暂存 HTML 是可直接运行的完整单文件：带宿主注入的运行时外壳、双端外框、
 * 设计令牌样式与页面脚本。单页模板只需要主视图的结构与共享积木类名，
 * 因此这里剥掉外壳、样式与脚本，只留下第一端主视图的节点树。
 */

/** 运行时外壳与页面脚本一起去掉的标签。 */
const STRIPPED_TAGS = 'script, style, link, meta, noscript, template'

/** 只在独立预览里出现的宿主条；嵌进工作台后本就隐藏，抽取时直接去掉。 */
const STANDALONE_ONLY_SELECTOR = '[data-lcoder-standalone-only]'

/** 双端装配写进 body 的端容器；只保留第一端。 */
const ADMIN_PORTAL_SELECTOR = '#portal-admin, .portal-admin'

/** 端内视图容器与视图根；它们只是运行时挂载点，不构成骨架。 */
const RUNTIME_CONTAINER_SELECTOR = '#portal-user, .portal-user, #app-view, [data-app-view]'

/**
 * 把元素的子节点提升到父节点位置后删除该元素。
 * @param element - 要拆掉外壳的元素。
 */
function unwrap(element: Element): void {
  const parent = element.parentNode
  if (parent === null) return
  while (element.firstChild !== null) parent.insertBefore(element.firstChild, element)
  element.remove()
}

/**
 * 去掉只在运行时才有意义的属性：宿主标记、内联事件与 `hidden`。
 *
 * 脚本被剥离后 `hidden` 会让内容永远不出现，因此一并移除；
 * 内联事件处理器引用的是已删除的函数，留着只会报错。
 * @param root - 遍历范围的根节点。
 */
function stripRuntimeAttributes(root: HTMLElement): void {
  for (const element of [...root.querySelectorAll('*')]) {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase()
      if (name.startsWith('data-lcoder') || name.startsWith('on') || name === 'hidden') {
        element.removeAttribute(attribute.name)
      }
    }
  }
}

/**
 * 规整序列化后的空行与行尾空白。
 * @param html - 元素序列化结果。
 * @returns 去掉多余空行与行尾空白的骨架。
 */
function normalizeSkeleton(html: string): string {
  return html
    .split('\n')
    .map(line => line.replace(/[ \t]+$/u, ''))
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/**
 * 抽取中性单页骨架：剥离运行时外壳样式与脚本、内联脚本、双端外框。
 *
 * 输入是可直接运行的暂存原型，输出是只含主视图节点的 HTML 片段，供单页模板编辑器预览与发布。
 * 页面靠脚本渲染、静态节点为空时返回空串，由调用方提示用户手写骨架。
 * @param stagedHtml - Studio 暂存或正式版原型 HTML。
 * @returns 中性骨架片段；没有可抽取的节点时为空串。
 */
export function extractNeutralPatternHtml(stagedHtml: string): string {
  const source = stagedHtml.trim()
  if (source === '') return ''
  const parsed = new DOMParser().parseFromString(source, 'text/html')
  const body = parsed.body
  for (const node of [...body.querySelectorAll(STRIPPED_TAGS)]) node.remove()
  for (const node of [...body.querySelectorAll(STANDALONE_ONLY_SELECTOR)]) node.remove()
  for (const node of [...body.querySelectorAll(ADMIN_PORTAL_SELECTOR)]) node.remove()
  for (const node of [...body.querySelectorAll(RUNTIME_CONTAINER_SELECTOR)]) unwrap(node)
  stripRuntimeAttributes(body)
  return normalizeSkeleton(body.innerHTML)
}
