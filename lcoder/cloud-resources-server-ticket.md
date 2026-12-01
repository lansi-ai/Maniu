# 工单：慢牛云官方资源托管服务端（一期）

## 0. 背景与现状

LCoder 客户端与 Kernel 已完成官方资源托管的前端/本地链路（2026-11-30 已合入主线）：

- Kernel `CloudApi` 已实现 6 个 `/v1/resources*` 调用（含 ETag/304、409 映射）与 `~/.lcoder/cloud-resources-cache/` 缓存、SHA-256 校验、脱敏打包（`.tar.gz`，≤5 MiB）；
- 客户端已实现资源库三栏云端合并、断网/404 静默回退、管理员维护模式、行业模板/单页模板编辑器、覆盖更新（`expectedRevision`）与 Studio 发布；
- **当前缺口全在云端**：`/v1/me` 不返回 `canManageOfficialResources`，`/v1/resources*` 未实现，所以真机只走内置保底，官方发布动作会得到结构化失败。

本工单交付后，桌面端应能完成「官方资源浏览 → 草稿 → 上线 → 覆盖更新 → 下架」全链路。

## 1. 范围

**做**：`/v1/me` 扩展、资源表与版本表、6 个资源接口、预签名上传/下载、ETag/304、权限与审计、种子数据、错误码。
**不做**：客户端 UI、Kernel 代码、CDN 之外的图片处理、多租户计费。

## 2. 数据模型

### 2.1 `cloud_resources`

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string/uuid | 资源主键，客户端用它做详情/更新/删除 |
| `slug` | string | 稳定标识，`^[a-z0-9._-]{1,64}$`；**同 kind 内唯一**；客户端用它做「云端覆盖内置」的合并键 |
| `kind` | enum | `design-system` \| `page-pattern` \| `prototype-template` \| `project-starter` |
| `scope` | enum | 本期固定 `official`（预留 `user`） |
| `status` | enum | `draft` \| `published` \| `archived` |
| `name` / `category` / `summary` | string | 展示字段；`category` 允许自由短标识（如 `retail`、`crm`、`modern`） |
| `portal` | enum? | `dual` \| `mobile` \| `desktop` |
| `manifest` | JSON object | 小元数据，见 §5 |
| `payload` | JSON object? | 小资源正文（design-system / page-pattern / prototype-template） |
| `payload_object_key` | string? | 大包对象存储 Key（project-starter） |
| `payload_sha256` | string? | 64 位小写 hex |
| `payload_bytes` | int? | ≤ 5 MiB |
| `revision` | int | 从 1 起，每次成功写入 +1 |
| `min_client_version` | string? | 可选，列表按 `x-lcoder-client-version` 过滤 |
| `created_by` / `updated_by` | string | 管理员用户 id |
| `created_at` / `updated_at` | timestamptz | UTC ISO8601 |

约束：`(kind, slug, scope)` 唯一；`published` 必须有完整 `payload` 或 `payload_object_key`；`payload_sha256` 与 `payload_bytes` 必须同 `payload_object_key` 一起出现。

### 2.2 `cloud_resource_revisions`

`id, resource_id, revision, action(create/update/publish/archive/delete), snapshot(json), actor_id, created_at`；至少保留最近 20 版，供审计与回滚排查。

## 3. 鉴权与权限

- 统一 `Authorization: Bearer <token>`；匿名/未登录读公开资源时接受 guest token（与现有 `/v1` 一致）。
- `/v1/me` 的用户对象新增 **`canManageOfficialResources: boolean`**（缺省 `false`）；仅运营/管理员账号为 `true`。
- 写接口（POST/PATCH/DELETE/upload-url）必须 `canManageOfficialResources === true`，否则 `403`；服务端是唯一权限判定方，客户端只按该字段显隐入口。
- `includeDrafts=true` 仅管理员生效；普通用户/匿名一律忽略并只回 `published`。
- 普通用户可见：`scope='official' AND status='published'`；管理员额外可见 `draft`、`archived`（当 `includeDrafts=true`）。

## 4. API 契约

通用：

- Base `/v1`，JSON（`accept: application/json`），请求体 JSON。
- 错误统一：`{ "error": { "code": "...", "message": "...", "requestId": "..." } }`；HTTP 状态码配合（400/401/403/404/409/413/422/429/500）。
- 客户端会带 `x-lcoder-client-version`。
- 列表 ETag、304 语义见 §7。

### 4.1 `GET /v1/me`（扩展现有）

响应保持现有结构，在 `user` 上新增：

```json
{ "user": { "...": "...", "canManageOfficialResources": false } }
```

### 4.2 `GET /v1/resources?kind=&includeDrafts=`

- 鉴权：可选。
- 查询：`kind`（可选）、`includeDrafts`（可选，仅管理员生效）。
- 响应 200：

```json
{ "items": [ ResourceSummary ] }
```

ResourceSummary 必备字段（缺一客户端会判响应不完整）：
`id, slug, kind, scope, status, name, category, summary, manifest(object), revision(number), updatedAt(string)`；可选 `portal`、`minClientVersion`。

- `ETag` 响应头；`If-None-Match` 命中返回 **304**（无 body）。
- 排序稳定（建议 `kind, slug`），保证 ETag 可复现。
- **缓存键注意**：Kernel 目前只有一份 catalog 缓存，客户端会在本地按 `kind`/草稿过滤。为避免「先请求 A 类型、再请求 B 类型却 304 命中 A 的缓存」，请二选一：
  1. **推荐**：忽略 `kind` 的过滤作用，始终返回当前身份可见的全量目录（客户端自己过滤），ETag 覆盖全量；
  2. 若要按 kind 过滤，则 ETag 必须仍然覆盖全量目录、且 `kind` 不影响 ETag；同时在 `includeDrafts=true` 时**不要返回 ETag/304**（管理员草稿列表直接 200），避免普通缓存被草稿污染。

### 4.3 `GET /v1/resources/{id}`

- 鉴权：可选；普通用户访问 `draft` 返回 404（不泄露存在性）。
- 响应 200：ResourceSummary 全字段 + 可选：
  - `payload`：小资源 JSON 正文
  - `payloadUrl`：大资源短期只读下载地址（建议 10 分钟）
  - `payloadSha256`、`payloadBytes`（必须与对象实际一致）
- 详情不要求 ETag。

### 4.4 `POST /v1/resources`（管理员）

请求体：

```json
{
  "slug": "retail-dual",
  "kind": "prototype-template",
  "status": "draft",
  "name": "...",
  "category": "retail",
  "summary": "...",
  "portal": "dual",
  "manifest": { "...": "..." },
  "payload": { "...": "..." }
}
```

- `status` 缺省 `draft`；允许直接 `published`。
- 校验：slug 格式与 `(kind,slug)` 唯一（409）、kind 枚举、manifest 必须 JSON 对象、payload 与 kind 匹配（§5）、大小限制（§9）。
- 响应 200/201：完整 ResourceDetail（含 `id`、`revision: 1`）；`Location` 可选。
- `draft` 不要求 payload 完整；`published` 必须完整（缺 payload → 422）。
- 冲突：同 slug 已存在 → `409 conflict`（客户端会提示改用覆盖更新）。

### 4.5 `PATCH /v1/resources/{id}`（管理员）

可更新字段：`name, category, summary, portal, manifest, payload, status, payloadObjectKey, payloadSha256, payloadBytes`。

- **必须**带 `expectedRevision: number`；与服务端当前 `revision` 不一致 → `409`：

```json
{ "error": { "code": "revision_mismatch", "message": "资源已被他人更新，请刷新后重试", "requestId": "..." } }
```

建议带当前版本（可放 `error.details.currentRevision`，客户端目前展示 message 即可）。

- 成功：`revision += 1`，写版本表，响应完整 ResourceDetail。
- 状态流转：`draft→published`、`published→archived`、`archived→published` 允许；`published→draft` 允许（视为撤回上线）；删除只允许 `draft`。
- 绑定大包：`payloadObjectKey + payloadSha256 + payloadBytes` 必须一起提交；服务端校验对象存在、大小与 SHA 一致，再与 `status` 一起原子提交（见 §6）。校验失败 → `422`/`409`，不得只改一半。

### 4.6 `POST /v1/resources/{id}/upload-url`（管理员）

请求：

```json
{ "contentType": "application/gzip", "contentLength": 1234567, "sha256": "<64hex>" }
```

响应：

```json
{ "uploadUrl": "https://...", "objectKey": "resources/<id>/<revision>-<sha>.tar.gz", "expiresInSeconds": 600 }
```

- 仅接受 `application/gzip`（可预留 zip）；`contentLength` ≤ 5 MiB；SHA 格式校验。
- `uploadUrl` 必须是可直接 `PUT` 的预签名地址（客户端只带 `content-type`，不带 Authorization）。
- `objectKey` 由服务端生成，禁止客户端指定；上传完成后 `PATCH` 绑定。
- 可选：上传完成后由存储回调或 PATCH 时 stat 校验大小/SHA。

### 4.7 `DELETE /v1/resources/{id}`（管理员）

- 仅删除 `draft`；`published`/`archived` → `409 conflict`（要求先下架；下架≠删除）。
- 成功：`204` 或 `{ "deleted": true }`；删除对象存储文件与版本记录（或软删）。

### 4.8 大包下载（`payloadUrl`）

- `GET /v1/resources/{id}` 返回短期签名 URL；`content-type: application/gzip`，支持 `Range` 可选。
- 客户端会校验 `payloadSha256` 与 `payloadBytes`，不匹配即拒收；请确保签名 URL 返回**原始字节**、不被网关改写或压缩。

## 5. 各 kind 的 manifest / payload 契约

客户端按以下字段渲染与合并，字段缺失按回退处理；请按此校验并在发布前拒绝不完整数据。

### 5.1 `design-system`

- `manifest`: `{ "tags"?: string[], "palette"?: string[], "densityLabel"?: string }`
- `payload`: `{ "tokensCss": string, "baseCss"?: string, "designSpec"?: string }`
- 发布校验：`tokensCss` 必须同时含 `:root` 与 `[data-theme="dark"]` 且都有 `--accent`（服务端可复核，客户端也拦）。
- 合并键：`slug`（需与内置 id 一致，如 `soft-card`、`modern-glass`、`crisp-compact`、`minimal-linear`、`retro-winform`、`pixel-8bit`、`rpg-fantasy`）。

### 5.2 `page-pattern`

- `manifest`: `{ "device": "mobile"|"desktop", "group": "home"|"browse"|"detail"|"account"|"free", "keywords"?: string[] }`
- `payload`: `{ "html": string }`（中性 HTML 骨架，无运行时外壳/脚本）
- 合并键：`slug`（内置 id 如 `mobile.home`、`desktop.crud-table`）。

### 5.3 `prototype-template`

- `manifest`: `{ "libraryId"?: string, "pages": [{ "name": string, "pattern": string, "portal": "user"|"admin"|"single", "layoutNote"?: string }], "designGuide"?: string, "requirementOutline"?: string[] }`
- `portal` 字段：`dual|mobile|desktop`
- 发布校验：至少 1 页、`pattern` 属于 10 个标准母版或 `custom`、端与页型一致、`designGuide` 非空。
- 合并键：`slug`（内置如 `retail-dual`）。

### 5.4 `project-starter`

- `manifest`: `{ "libraryId"?: string, "modules"?: string[], "designGuide"?: string }`
- `payload`: 空对象；正文走 `payloadObjectKey/payloadSha256/payloadBytes`（`.tar.gz`，内部含 `server.mjs`、`public/index.html`、`.spec/...` 等）。
- 发布：`POST /v1/resources` 建草稿 → `upload-url` → PUT → `PATCH` 绑定并切状态（与客户端 `publishProjectStarter` 流程一致）。
- 合并键：`slug`（内置如 `retail`、`booking`、`crm`、`community`、`kanban`）。

## 6. 上传与完整性

1. 服务端生成 `objectKey`（勿用客户端文件名），限制 5 MiB。
2. 预签名 URL 有效期 10 分钟，`PUT` 仅允许 `application/gzip`。
3. `PATCH` 绑定时校验 `objectKey` 归属该资源、对象存在、`contentLength` 与 `sha256` 与请求一致；不一致返回 422（`payload_integrity`）。
4. 对象存储 Key 不可枚举；下载走短期签名。
5. 失败清理：上传成功但 PATCH 失败时，草稿保留（客户端提供删除草稿），对象可延迟清理。

## 7. 缓存与 ETag

- 仅列表接口支持 ETag/304。
- ETag 必须能代表「当前身份可见目录」的完整状态；建议由 `max(updated_at), count, role, includeDrafts` 派生，**不要把 `kind` 计入**（理由见 4.2）。
- 304 必须返回相同 `ETag` 头、无 body。
- 建议 `Cache-Control: private, no-cache`（允许用 ETag 协商，不允许中间缓存共享）。
- 普通用户与管理员（含草稿）不要共用同一 ETag；`includeDrafts=true` 时可选择不返回 ETag（直接 200）。

## 8. 错误码（客户端按 code 分支）

| HTTP | code | 场景 |
|---|---|---|
| 400 | `invalid_request` | JSON/字段类型错误 |
| 401 | `unauthorized` | 令牌缺失/失效 |
| 403 | `forbidden` | 非管理员写、非法 includeDrafts（按忽略处理则不需要） |
| 404 | `not_found` | 资源不存在；普通用户看草稿 |
| 409 | `conflict` | slug 重复、删除已发布、状态非法 |
| 409 | `revision_mismatch` | `expectedRevision` 过期 |
| 413 | `payload_too_large` | 超过 5 MiB / JSON 过大 |
| 422 | `validation_failed` | kind/payload 不完整、母版/端不一致 |
| 422 | `payload_integrity` | 上传对象 SHA/字节不符 |
| 429 | `rate_limited` | 写接口限流（建议 30/min/账号），带 `Retry-After` |
| 500 | `internal_error` | 未预期错误，带 `requestId` |

## 9. 校验与限额

- JSON 请求体 ≤ 256 KB；`payload` 内单字段 ≤ 200 KB；`.tar.gz` ≤ 5 MiB。
- slug：`^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$`，禁止 `..`、`/`、空白。
- `manifest` 必须是 JSON 对象；拒绝未知顶层类型（数字/数组）。
- 发布（`status=published`）前必须通过 §5 的 kind 校验。
- 列表分页：一期最多返回 500 条（超出按 `updated_at desc` 截断并记录日志）。

## 10. 种子与迁移

- 新增表用幂等迁移（`IF NOT EXISTS`），不改已有表字段语义。
- 种子（幂等，按 `(kind,slug)` upsert，**只插不覆盖**）：
  - 7 套设计系统（slug 与客户端内置 id 一致）
  - 10 套单页母版（`mobile.home` … `desktop.settings`）
  - 6 套行业模板（`retail-dual`、`booking-dual`、`crm-desktop`、`community-mobile`、`productivity-desktop`、`healthcare-dual`）
  - 5 套全栈项目（`retail`、`booking`、`crm`、`community`、`kanban`，均为 `draft` 或按需 `published`）
- 种子初始 `status='draft'`，避免未经审核直接上线；管理员在客户端确认后发布。

## 11. 安全与审计

- 服务端独立鉴权，不能只信客户端显隐。
- 每次写操作记录 actor、action、revision、IP/UA 摘要、requestId。
- 审计日志保留 ≥ 180 天；版本快照保留最近 20 版。
- 输入：`payload.html` 原样存储（客户端沙箱渲染），只做大小与 JSON 校验；下载 `Content-Type` 固定并带 `X-Content-Type-Options: nosniff`。
- 预签名 URL 绑定方法/类型/长度（若存储支持）。
- 写接口按账号限流并支持封禁。

## 12. 可观测性

- 结构化日志：`requestId, actor, action, resourceId, kind, revision, status, durationMs, result`。
- 指标：列表 200/304 比例、写成功率、409/422 比例、上传字节与失败率、下载完整性失败数。
- 管理端（可选）：按 kind/status 统计与最近变更列表。

## 13. 测试与验收

### 必测

1. **匿名/普通用户**：`GET /v1/resources` 只返回 `published`；`includeDrafts=true` 被忽略；`GET /resources/{draft-id}` → 404。
2. **管理员**：`/v1/me` 返回 `canManageOfficialResources: true`；能建草稿、上线、下架、删除草稿；`POST /upload-url` → PUT → PATCH 绑定成功且 `revision` 递增。
3. **ETag**：两次列表一致时第二次带 `If-None-Match` 得到 304 且 `ETag` 相同；数据变更后 ETag 变化返回 200。
4. **乐观锁**：用旧 `expectedRevision` PATCH → 409 `revision_mismatch`，资源内容不变。
5. **完整性**：上传字节或 SHA 与声明不符 → 422 `payload_integrity`，资源不绑定。
6. **限额**：>5 MiB 上传申请 → 413；超大 JSON → 413/422。
7. **kind 校验**：`prototype-template` 缺 `pages`/`designGuide` 发布 → 422；`page-pattern` 无 `payload.html` → 422。
8. **删除语义**：删除 `published` → 409；先下架再删草稿成功。

### 验收脚本（示意）

```bash
BASE=http://127.0.0.1:5081/v1
TOKEN=<管理员 access token>

curl -s $BASE/me -H "authorization: Bearer $TOKEN" | jq .user.canManageOfficialResources

curl -s "$BASE/resources?kind=page-pattern" -D headers -o body.json
ETAG=$(grep -i '^etag:' headers | cut -d' ' -f2)
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/resources" -H "if-none-match: $ETAG"   # 期望 304

curl -s -X POST $BASE/resources -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"slug":"mobile.home","kind":"page-pattern","status":"draft","name":"综合首页","category":"home","summary":"首页","manifest":{"device":"mobile","group":"home"},"payload":{"html":"<main>...</main>"}}'

curl -s -X PATCH $BASE/resources/<id> -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"expectedRevision":1,"status":"published"}'

curl -s -X PATCH $BASE/resources/<id> -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"expectedRevision":1,"name":"过期版本"}'    # 期望 409 revision_mismatch
```

## 14. 交付里程碑

1. **M1**：`/v1/me` 加字段；表 + 只读列表/详情（含 ETag/304）；种子数据。→ 客户端资源库能出现云端条目。
2. **M2**：管理员建草稿/更新/删除；409 与校验；审计。→ 客户端官方维护模式可编辑发布（页面/母版类）。
3. **M3**：上传/下载链路与全栈项目发布；完整性校验。→ 「存为项目模板 → 覆盖更新」可用。
4. **M4**：限流、指标、运营统计与联调回归。

## 15. 联调与回滚

- 客户端以 `/v1/me` 的 `canManageOfficialResources` 为开关；未实现前保持 `false` 即自动退回内置保底，不会白屏。
- 若需临时开放联调：仅对测试账号返回 `true`，或按设计稿加环境开关。
- 回滚策略：资源接口 5xx/404 时客户端静默回退，不影响既有内置资源；不要求服务端降级伪造空列表。
