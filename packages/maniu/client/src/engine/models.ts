/** 慢牛的模型目录查询。引擎版本和远程路径由桌面主进程解析。 */

import type { LcoderApi, RemoteResult } from '@maniu/desktop/contract'

/**
 * @param call - 指定窗口的调用通道，默认走当前窗口的 preload。
 * @returns 模型目录或宿主返回的原始失败。
 */
export function listModels(call: LcoderApi['call'] = (namespace, method, args) => window.maniu.call(namespace, method, args)): Promise<RemoteResult> {
  return call('maniuModels', 'list', {})
}
