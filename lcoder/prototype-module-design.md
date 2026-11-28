# LCoder 原型模块设计文档

> **阅读指南（由简入繁）**
> - **第一部分（一分钟看懂）**：原型模块是做什么的、怎么做到「基于素材库生成」且「让最终代码与原型一致」。
> - **第二部分（机制与原理）**：素材库三重生效机制、双端独立风格与共享数据、智能推荐与错配提醒、多屏与暗夜体验、编码阶段衔接。
> - **第三部分（代码级详细设计）**：文件地图、提示词拼装与作用域隔离、宿主 ↔ `iframe` 通信协议、质量门禁错误码、版本暂存与快照机制。
>
> 关联文档：[组件素材库模块设计文档](./design-system-library-design.md)

---

## 第一部分：一分钟看懂

### 1. 原型模块是做什么的？

原型模块（Prototype）负责把项目的**需求文档**转化为**离线可交互的高保真活原型**，并提供版本管理（待确认修改 / 当前正式版 / 历史快照）、双端切换（用户端 / 管理端）、多设备预览（桌面端 + 4 种手机屏幕比例）与暗夜主题实时同步。

### 2. 它解决什么核心问题？

1. **让素材库真正控制原型外观**：生成前自动把选定素材库落盘到 `.spec/design-system/`，把可执行 CSS 变量与 `.ui-*` 基础类直接硬注入 Prompt，并在提交前用质量门禁机械校验，杜绝 AI 忽略素材库。
2. **贴合真实双端项目**：现实项目常同时包含用户端与管理端且风格不同（如商城用户端用「柔和卡片」，管理端用「经典规整」）；原型支持两端独立选素材库、独立微调，同时共享同一份内存业务数据。
3. **打通「活原型 → 真实代码」**：已确认的活原型（`.spec/prototypes/__project__/index.html`）与落盘的设计系统（`.spec/design-system/`）共同作为后续编码研发的视觉真相源，让最终程序与原型完全一致。

### 3. 核心流程图

```mermaid
flowchart TD
  R["需求文档<br/>.spec/requirements/"] --> REC["前端纯函数自动推荐<br/>双端范围 + 素材库 + 场景风格"]
  REC --> MODAL["HeroUI 极简弹窗<br/>默认只看推荐摘要，按需展开微调"]
  MODAL -->|"点击开始生成"| PRE["1. 可选参考网址抓取 prototype/prefetch<br/>2. 素材库落盘 prototype/syncDesignSystem"]
  PRE --> PROMPT["拼装 Prompt<br/>内联作用域化 tokens.css + base.css<br/>+ 通用高质量规则"]
  PROMPT --> AGENT["maniu-prototype 生成单文件活原型<br/>调用 prototype_stage 提交暂存"]
  AGENT --> GATE["quality.ts 机械质量门禁<br/>令牌复用 / 暗夜 / 双端 / 脚本语法 / 零外链"]
  GATE -->|"不通过：返回结构化失败项"| AGENT
  GATE -->|"通过：写 staged.json"| VIEW["原型页实时画布<br/>用户端/管理端 + 桌面/4比例手机 + 暗夜同步"]
  VIEW -->|"采纳为正式版"| COMMIT[".spec/prototypes/__project__/index.html"]
  COMMIT --> DEV["编码研发阶段<br/>读取 .spec/design-system/ + 活原型"]
```

---

## 第二部分：模块设计与核心原理

### 1. 素材库如何真正生效（三重闭环）

1. **生成前自动落盘**：点击「开始生成」时，前端先调用 `prototype/syncDesignSystem`，把所选素材库原子写入项目工作区 `.spec/design-system/`（单端写根目录，双端分写 `user/` 与 `admin/`）。
2. **Prompt 硬注入 + 作用域隔离**：
   - 核心 `tokens.css` + `base.css` 直接内联进 Prompt（不依赖 AI 自觉 `read_file`，省一轮工具调用且 100% 必定看到），并强制要求原样保留并复用变量与 `.ui-*` 类；
   - 同时告知 AI 完整跨端契约位于 `.spec/design-system/.../DESIGN.md` 可随时查阅；
   - 双端选用不同素材库时，自动包裹为 `.portal-user` 与 `.portal-admin` 作用域，两端视觉完全独立、互不串色。
3. **提交前机械门禁（`quality.ts`）**：AI 调用 `prototype_stage` 暂存原型时，内核自动检查是否真正使用了素材库核心 CSS 变量、是否具备暗夜主题与双端结构；不达标直接拦截并把具体缺失项返给 AI 修正。

### 2. 智能推荐、错配提醒与极简渐进披露弹窗

- **自动推荐**：前端根据当前需求文档内容自动推断推荐的生成范围（双端 / 仅用户端 / 仅管理端）以及各端推荐的素材库与场景风格。
- **默认极简**：点「重新生成」后弹窗默认只展示一张紧凑的推荐方案摘要卡（用户端 / 管理端 / 适配与主题）+ 2 行可选补充说明 + 「开始生成」，减少决策负担。
- **按需展开**：点击某行编辑图标（或右上角全部展开图标）才展开该端的 HeroUI `Select`（选素材库）、场景风格 `Chip`、可选参考网址（接入已有宿主 `prototype/prefetch` 抓取样式摘要）。
- **错配温和提示**：结合素材库的 `suitability.avoidFor` 与场景风格判断明显不匹配组合（如商城用户端选「经典规整」或「现代微光」、管理端选「柔和卡片」），显示温和提示条与一键「采用推荐」。

### 3. 通用高质量原型规则（领域无关，不按行业硬编码）

- **默认暗夜主题**：默认同时生成亮色与 `[data-theme="dark"]` 两套主题，并随主界面亮/暗切换实时同步。
- **双端共享内存数据**：同一份 HTML 中 `#portal-user` 与 `#portal-admin` 共用同一份内存状态对象，在一端新建/下单/提交，切到另一端立刻可见并可操作。
- **离线精致视觉**：在零外链安全约束下，商品图、封面、插画与图标使用简洁内联 SVG 或柔和渐变卡片，禁止出现丑陋灰框或破图 `<img>`。
- **即时交互反馈**：提交、保存、删除、状态切换等动作必须伴随即时 DOM 更新与轻量 Toast 提示。
- **动态篇幅**：取消旧版写死的 `250-450` 行上限，按需求数量与端数自然展开。

### 4. 多屏预览与版本生命周期

- **画布顶栏能力**：
  - 「用户端 / 管理端」业务端切换；
  - 「桌面端 / 手机端」设备切换，手机端提供 4 种常用比例（`375×667 16:9`、`390×844 19.5:9`、`430×932 19.5:9`、`360×800 20:9`）与简洁手机外框；
  - 「仅改当前端」快捷入口，打开弹窗自动锁定当前预览端并展开微调；
  - 沙箱隔离：预览 `iframe` 运行在 `sandbox="allow-scripts allow-forms"`（无 `allow-same-origin`）叠加离线 CSP 下，既可真实点击交互，又彻底隔离宿主权限与外网。
- **版本流转**：AI 修改先落 `staged.json`（待确认修改），人工预览认可后「采纳为正式版」覆盖 `index.html`，覆盖前自动归档旧正式版到 `history/<id>.html` 快照（支持一键回滚）。

### 5. 编码研发阶段一致性闭环

在 `preset-maniu-architect`、`preset-maniu-review` 与任务执行提示词中明确「视觉单一真相源」规则：
- 凡涉及 UI 的设计与研发任务，动手前必须先读取 `.spec/design-system/`（`tokens.css` + `DESIGN.md`）和已确认活原型 `.spec/prototypes/__project__/index.html`；
- 无论目标项目使用 React / Tailwind / Vue / Flutter / Electron / 小程序，色板、圆角、阴影、控件高度与亮/暗主题必须从 `.spec/design-system/tokens.css` 映射落地，禁止硬编码魔法色值和私自偏离原型布局；
- 代码评审阶段将「令牌遵守、反模式禁令、暗夜一致、与活原型一致」列为必查项。

---

## 第三部分：代码级详细设计

### 1. 文件与模块地图

| 层级 | 文件路径 | 核心职责 |
| --- | --- | --- |
| **Client · 推荐引擎** | `packages/lcoder/client/src/prototype/recommend.ts` | 纯函数：按需求文档推断双端推荐素材库与场景风格，结合 `suitability` 输出错配提示与一键修复 |
| **Client · 提示词拼装** | `packages/lcoder/client/src/prototype/prompt.ts` | `buildProjectPrototypeRegeneratePrompt`、`buildPrototypePrompt`：单端/双端作用域 CSS 硬注入、通用规则与参考网址摘要拼装（移除旧 `PROTOTYPE_SECTIONS` 与行数硬上限） |
| **Client · 原型页 UI** | `packages/lcoder/client/src/pages/prototype-page.tsx` | 左侧版本列表、右侧画布顶栏（双端切换 / 桌面与 4 比例手机 / 仅改当前端）、`postMessage` 主题与端同步、HeroUI 极简重新生成弹窗 |
| **Client · Remote 封装** | `packages/lcoder/client/src/prototype/remote.ts` | `prefetchStyle`、`syncDesignSystem`、`getStaged`、`commitStaged`、`discardStaged`、`listSnapshots`、`getSnapshot`、`restoreSnapshot` |
| **Client · 沙箱安全** | `packages/lcoder/client/src/prototype/sandbox-html.ts` | `PROTOTYPE_INTERACTIVE_SANDBOX` 与 `withOfflineInteractiveCsp` 离线 CSP 注入 |
| **Kernel · 宿主服务** | `packages/lcoder/kernel/src/prototype/controller.ts` | `PrototypeController` 全部 `@Remote` 方法（均返回裸值，错误抛 `RemoteError`） |
| **Kernel · 持久化** | `packages/lcoder/kernel/src/prototype/paths.ts`、`store.ts`、`types.ts` | `.spec/prototypes/__project__/` 读写、`writeAtomic` 原子写、快照滚动裁剪 |
| **Kernel · 网页摘要** | `packages/lcoder/kernel/src/prototype/summary.ts` | `prefetch` 复用宿主 `ctx.web.fetch`，仅抽取结构化样式摘要（不回传不可信网页原文） |
| **Kernel · 质量门禁** | `packages/lcoder/kernel/src/prototype/quality.ts` | `validatePrototypeHtml` 机械校验（脚本语法、DOM ID、标签平衡、零外链、关键词覆盖、设计系统令牌、暗夜与双端结构） |
| **Profile · 角色提示词** | `lcoder/desktop-profile.patch.yml` | `preset-maniu-prototype`（去重瘦身）、`preset-maniu-architect` & `preset-maniu-review`（开发与评审视觉一致性约束） |

### 2. 宿主画布 ↔ 活原型 `iframe` 通信协议

由于预览 `iframe` 禁用 `allow-same-origin`，宿主与活原型之间通过 `window.postMessage` 通信：

| 方向 | 消息载荷 | 活原型响应行为 |
| --- | --- | --- |
| 宿主 → `iframe` | `{ type: 'set-theme', theme: 'light' \| 'dark' }` | 执行 `document.documentElement.setAttribute('data-theme', theme)`，同步切换亮/暗变量（宿主在主题切换及 `iframe.onLoad` 时触发） |
| 宿主 → `iframe` | `{ type: 'switch-portal', portal: 'user' \| 'admin' }` | 切换 `#portal-user` 与 `#portal-admin` 的显示状态，保留共享内存数据 |

### 3. 双端 CSS 作用域隔离原理

当 `portalScope === 'both'` 且用户端与管理端选用不同素材库时，`prompt.ts` 将两套令牌隔离注入：

```css
/* 用户端独立视觉作用域 */
.portal-user { /* 用户端亮色 tokens */ }
[data-theme="dark"] .portal-user { /* 用户端暗夜 tokens */ }

/* 管理端独立视觉作用域 */
.portal-admin { /* 管理端亮色 tokens */ }
[data-theme="dark"] .portal-admin { /* 管理端暗夜 tokens */ }

/* 共享基础组件层全部消费 var(--*) 语义变量，自动随所在容器生效 */
```

### 4. 质量门禁机械判定清单（`quality.ts`）

| 错误码 (`code`) | 判定方式 | 拦截目标 |
| --- | --- | --- |
| `SCRIPT_SYNTAX_ERROR` | `node:vm` `new Script(body)` 编译检查 | 拦截内联 JS 语法错误 |
| `MISSING_DOM_ID` | 静态比对 `getElementById(id)` 与 HTML 声明的 `id` 集合 | 拦截点击无效的死脚本 |
| `EXTERNAL_RESOURCE` | 匹配外链 `http(s)://` 资源引用 | 保证 100% 离线可运行 |
| `UNBALANCED_TAGS` | 剥离 `<script>/<style>` 正文后的容器标签栈校验 | 拦截截断或残缺 HTML |
| `DESIGN_SYSTEM_TOKENS_MISSING` | 检查 `<style>` 中是否包含选定素材库的核心语义变量（`--bg-canvas`、`--bg-surface`、`--accent`、`--radius-card` 等） | 防止模型忽略素材库 |
| `DARK_THEME_MISSING` | 开启暗夜主题时检查 `[data-theme="dark"]` 与 `set-theme` 监听 | 保证暗夜模式真实可用 |
| `DUAL_PORTAL_MISSING` | 双端模式时检查 `portal-user` 与 `portal-admin` 容器标识 | 保证双端视图完整 |

### 5. `.spec/prototypes/` 磁盘结构

```text
<workspace>/.spec/prototypes/
└── __project__/                # 项目级统一活原型作用域
    ├── index.html              # 当前已确认的正式版活原型
    ├── staged.json             # 待确认修改（含 html、changeKind、summary、changedDomPaths）
    ├── history/                # 每次采纳正式版前的自动快照归档
    │   └── <timestamp>-<seq>.html
    └── refs/                   # 上传的参考图等附件
```

### 6. 交互原型与测试验收点

- **视觉与交互参考原型**：`tmp/ui-prototypes/prototype-regen-modal.html`（宽版 800px 全展开弹窗 + HeroUI 磨砂下拉 + 右侧实时素材库组件预览）。
- **核心单测覆盖点**：
  - `recommend.ts`：不同业务偏向与自定义偏向下的动态推荐、不推荐列表与错配判定/修复；
  - `prompt.ts`：单端与双端作用域 CSS 注入、各端独立设备适配、暗夜/共享状态/内联 SVG 规则输出；
  - `prototype-page.tsx`：生成前调用 `syncDesignSystem`（与可选 `prefetchStyle`）、`postMessage` 切换端与同步主题、等比缩放多设备预览；
  - `quality.ts`：`DESIGN_SYSTEM_TOKENS_MISSING`、`DARK_THEME_MISSING`、`DUAL_PORTAL_MISSING`、`RENDERED_UNDEFINED` 拦截与放行用例。

---

## 第四部分：原型引擎 2.0 演进架构（面向复杂 PRD）

针对复杂真实 PRD（例如双端合计 25–30 个功能模块、单文件体积逼近 80 KB）暴露出的**单次生成注意力衰减、漏模块、运行期 `undefined` / 横向溢出、重复手写基础设施**等系统性瓶颈，原型引擎按以下 4 根支柱演进：

1. **宿主注入标准运行时外壳（Runtime Shell）**：
   - 将 `tokens.css + base.css`、细滚动条、`set-theme` / `switch-portal` `postMessage` 监听、嵌入态自动隐藏内置悬浮条、Toast 引擎统一由 LCoder 装配层注入；AI 只专注编写业务视图与业务交互，节省 25%+ 输出篇幅且保证协议永不写歪。
2. **双端物理拆开生成（打破单次输出上限）**：
   - 简单单端项目保持一次生成；双端或复杂项目拆分为**用户端与管理端各自独立生成**（再由宿主装配或按端切换预览），单次输出控制在 25–40 KB 甜蜜区，避免后半段缩水与注意力失焦。
3. **两阶段生成：先出页面蓝图（Sitemap / IA），再绘制页面**：
   - 生成前先从 PRD 抽出结构化页面清单（一级导航最多 4–5 个、二级子页、登录/改密等认证流程与核心状态机），核对覆盖率无遗漏后再进入绘制阶段。
4. **真实 DOM 运行期自检**：
   - 在现有静态 `quality.ts` 门禁之上，增加真实渲染验收（检测 `window.onerror`、渲染后可见文本是否含 `undefined` / `NaN`、`375px` 宽度是否发生 `scrollWidth > clientWidth` 横向溢出、切端与暗夜消息是否生效），将运行期低级缺陷拦截在进入画布之前。
