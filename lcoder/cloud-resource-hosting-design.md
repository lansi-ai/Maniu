# 慢牛云官方资源托管对接方案（素材 / 单页母版 / 行业模板 / 全栈项目）

## 1. 背景与架构分工

LCoder 客户端已建成四层资源体系（设计风格素材、单页母版、行业原型模板、全栈项目模板），统一收口在「资源库（素材 / 模板 / 项目）」中。

为实现官方资源动态运营更新、同时**避免在慢牛云 Web 端重复开发可视化设计器**，采用以下职责边界：

- **慢牛云后端**：只做 **统一资源注册表 + RBAC 鉴权 + 乐观锁版本管理 + 对象存储预签名分发 + 操作审计**（零前端设计器页面）。
- **LCoder 客户端**：承担全部 **消费（拉取、缓存、断网兜底）** 与 **官方资源原地创作、质检、草稿自测、一键发布/更新/下架**。

---

## 2. 统一数据模型（1 张核心表 + 版本/审计表）

### 2.1 `cloud_resources`（核心资源表）

| 字段 | 类型 | 必填 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `varchar(64)` | 是 | 全局唯一 ID（如 `res_xxx` 或稳定 slug `official-soft-card`） |
| `slug` | `varchar(64)` | 是 | 同 `kind` 下唯一短标识（如 `soft-card`、`retail-dual`） |
| `kind` | `varchar(32)` | 是 | 枚举：`design-system` \| `page-pattern` \| `prototype-template` \| `project-starter` |
| `scope` | `varchar(16)` | 是 | 枚举：`official`（本期） \| `user`（预留个人云同步） |
| `status` | `varchar(16)` | 是 | 枚举：`draft`（草稿，仅管理员可见） \| `published`（已上线，全员可见） \| `archived`（已下架，老项目可按版本回溯） |
| `name` | `varchar(80)` | 是 | 展示名称 |
| `category` | `varchar(40)` | 是 | 分类标识（如 `retail`、`booking`、`modern`） |
| `summary` | `varchar(240)` | 是 | 一句话短简介 |
| `portal` | `varchar(16)` | 否 | `dual` \| `mobile` \| `desktop`（模板与项目必填） |
| `manifest_json` | `jsonb` | 是 | 轻量列表元数据（色板、密度、页面与母版映射、`designGuide` 等，列表接口直接返回） |
| `payload_json` | `jsonb` | 否 | 小资源正文（`design-system` 的 `tokensCss`/`baseCss`/`designSpec`、`page-pattern` 的 HTML 骨架等） |
| `payload_object_key` | `varchar(256)` | 否 | 大资源（`project-starter` 全栈源码包）在 OSS 的对象 Key |
| `payload_sha256` | `varchar(64)` | 否 | 大资源包 SHA-256 十六进制摘要（客户端下载后强制校验） |
| `payload_bytes` | `integer` | 否 | 大资源包字节数 |
| `min_client_version` | `varchar(24)` | 否 | 最低兼容客户端版本（如 `0.4.0`） |
| `revision` | `integer` | 是 | 递增版本号，从 1 开始，更新时作乐观锁 |
| `created_by_user_id` | `varchar(64)` | 是 | 创建者 `userId` |
| `updated_by_user_id` | `varchar(64)` | 是 | 最后修改者 `userId` |
| `created_at` | `timestamptz` | 是 | 创建时间 |
| `updated_at` | `timestamptz` | 是 | 更新时间 |

### 2.2 `cloud_resource_revisions`（历史版本与审计表）

每次 `POST` / `PATCH` 写入一条不可变快照：`id`, `resource_id`, `revision`, `action` (`create` | `update` | `publish` | `archive`), `manifest_json`, `payload_json`, `payload_object_key`, `payload_sha256`, `operator_user_id`, `created_at`。用于审计追溯与一键回滚。

---

## 3. 安全红线（绝对防止越权）

1. **`canManageOfficialResources` 仅作客户端 UI 显隐提示，服务端 100% 独立鉴权**：
   - 所有写接口（`POST` / `PATCH` / `DELETE` / `upload-url`）必须从 `Authorization: Bearer <accessToken>` 解析 `userId`，实时查询服务端数据库的官方维护者角色/白名单表，未命中一律返回 `403 forbidden`。
2. **草稿严格隔离**：
   - 普通用户即使手动传 `GET /v1/resources?includeDrafts=true` 或直接请求草稿 `GET /v1/resources/:draftId`，服务端必须强制过滤 `status = 'published'`，草稿返回 `404 not_found`。
3. **OSS 预签名直传受控**：
   - `upload-url` 接口先做管理员鉴权；签发的预签名 PUT URL 必须锁定固定 `objectKey`、最大体积 `<= 5 MiB`、过期时间 `<= 300s`、限定 `Content-Type: application/gzip` 或 `application/zip`。
4. **完整性校验与安全脱敏**：
   - 客户端上传 `project-starter` 前强制排除 `.git`、`node_modules`、`.env*`、`*.db`、`dist`、`lib`；
   - 客户端下载 `project-starter` 后强制校验 `payloadSha256`，不匹配直接拒绝解压释放。

---

## 4. REST API 契约（对齐现有慢牛云 `/v1/*` 风格）

统一错误体沿用现有慢牛云格式：

```json
{
  "error": {
    "code": "forbidden",
    "message": "当前账号无官方资源管理权限",
    "requestId": "req_01j..."
  }
}
```

### 4.1 扩展 `GET /v1/me`

在现有 `user` 对象中新增 1 个布尔字段：

```json
{
  "user": {
    "id": "usr_123",
    "displayName": "张工",
    "phoneMasked": "138****8888",
    "status": "active",
    "canManageOfficialResources": true
  },
  "quota": { "...": "..." },
  "estimate": { "...": "..." }
}
```

### 4.2 `GET /v1/resources`（拉取资源目录列表）

- **鉴权**：支持匿名 guest token 或用户 access token（未登录或普通用户仅返回 `scope='official' AND status='published'`）。
- **查询参数**：
  - `kind`（可选）：`design-system` \| `page-pattern` \| `prototype-template` \| `project-starter`
  - `includeDrafts`（可选布尔）：仅当服务端确认当前账号具备官方管理权限时生效，否则忽略。
  - `clientVersion`（可选）：服务端过滤掉 `min_client_version` 高于它的资源。
- **缓存头**：响应返回 `ETag`，客户端带 `If-None-Match` 命中时返回 `304 Not Modified`。
- **响应示例（200）**：

```json
{
  "items": [
    {
      "id": "res_soft_card",
      "slug": "soft-card",
      "kind": "design-system",
      "scope": "official",
      "status": "published",
      "name": "柔和卡片",
      "category": "modern",
      "summary": "大圆角轻白卡，友好大触控",
      "manifest": {
        "palette": ["#E11D48", "#F97316", "#F4F4F5"],
        "densityLabel": "library.density.roomy"
      },
      "revision": 3,
      "updatedAt": "2026-11-30T12:00:00Z"
    }
  ]
}
```

### 4.3 `GET /v1/resources/:id`（获取单条完整资源）

- **响应示例（200）**：在列表项字段基础上增加：
  - `payload`（小资源直接返回 JSON 对象，如 `{ tokensCss, baseCss, designSpec }`）
  - `payloadUrl`（大资源签发短期只读下载 URL，如 10 分钟有效）
  - `payloadSha256`、`payloadBytes`

### 4.4 `POST /v1/resources`（创建官方资源，仅管理员）

- **请求体**：

```json
{
  "slug": "retail-dual-v2",
  "kind": "prototype-template",
  "status": "draft",
  "name": "零售商城双端",
  "category": "retail",
  "summary": "手机商城 + 商品订单后台",
  "portal": "dual",
  "manifest": {
    "libraryId": "soft-card",
    "pages": [
      { "name": "商城首页", "pattern": "mobile.home", "portal": "user" },
      { "name": "个人中心", "pattern": "mobile.profile-grid", "portal": "user" }
    ],
    "designGuide": "个人中心采用 4 列图标宫格；下单走底部抽屉。"
  },
  "payload": {}
}
```

- **响应（201）**：返回完整资源对象（含生成的 `id` 与 `revision: 1`）。

### 4.5 `PATCH /v1/resources/:id`（更新内容或切换发布状态，仅管理员）

- **请求体**：支持部分更新 `name` / `category` / `summary` / `portal` / `manifest` / `payload` / `payloadObjectKey` / `payloadSha256` / `payloadBytes` / `status`（`draft` / `published` / `archived`），**必带 `expectedRevision`**；版本号不匹配返回 `409 conflict`。

### 4.6 `POST /v1/resources/:id/upload-url`（签发大包直传地址，仅管理员）

- **请求体**：`{ "contentType": "application/gzip", "contentLength": 64210, "sha256": "<64-hex>" }`
- **响应（200）**：

```json
{
  "uploadUrl": "https://oss.example.com/...",
  "objectKey": "official/project-starter/res_retail/rev-2.tar.gz",
  "expiresInSeconds": 300
}
```

上传完成后，客户端调用 `PATCH /v1/resources/:id` 绑定 `payloadObjectKey`、`payloadSha256`、`payloadBytes` 并可同时设 `status: 'published'`。

### 4.7 `DELETE /v1/resources/:id`（删除草稿，仅管理员）

- 仅允许删除 `status === 'draft'` 的记录；已发布记录返回 `409 conflict` 并提示改用 `PATCH status='archived'` 下架。

---

## 5. 客户端本地缓存与断网兜底策略

- 本地缓存目录：`~/.lcoder/cloud-resources-cache/`
  - `catalog.json`（缓存列表与 `etag`）
  - `items/<id>-r<revision>.json`（已拉取的资源正文）
  - `packages/<id>-r<revision>.tar.gz`（已下载并通过 SHA-256 校验的全栈项目包）
- 合并优先级：**云端已发布官方资源（含管理员草稿） > 客户端内置保底种子 > 用户本机自建资源**；同 `slug` 时云端版本覆盖内置保底版本，实现免发版热更新官方资源。
- 断网 / 未登录时自动回退到本地缓存与内置保底种子，界面零白屏。
