/**
 * 云端路由的浏览器侧常量。
 *
 * 值与 `@maniu/kernel` 的宿主常量一致；客户端只读，不参与路由注册。
 * 模型 id 由 `GET /v1/models` 驱动，这里不保留任何默认别名。
 */
export const CLOUD_USER_ROUTE = 'lcoder-cloud'
/** 旧版本匿名立项会话用的路由；桌面端已去匿名，只用来识别遗留会话并切回用户路由。 */
export const CLOUD_LEGACY_GUEST_ROUTE = 'lcoder-cloud-guest'
