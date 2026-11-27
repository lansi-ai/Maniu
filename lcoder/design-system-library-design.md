# LCoder 组件素材库模块设计文档

> **阅读指南（由简入繁）**
> - **第一部分（一分钟看懂）**：素材库是做什么的、为什么必须重构、和下游模块的关系。
> - **第二部分（机制与原理）**：核心交付物、7 套纯视觉内置库、统一组件展板与自定义流程。
> - **第三部分（代码级详细设计）**：文件地图、TypeScript 数据模型、兼容迁移、`.spec/design-system/` 落盘结构与 Remote 接口契约。
>
> 关联文档：[原型模块设计文档](./prototype-module-design.md)

---

## 第一部分：一分钟看懂

### 1. 素材库模块是做什么的？

素材库模块（Component Library / Design System Pack）负责管理项目的**「视觉语言与组件设计规范」**——定义产品**长什么样**（色彩、字体、圆角、阴影、控件高度、亮/暗双主题、组件状态与反模式禁令），**不承载具体业务内容或行业模板**。

### 2. 它解决什么核心问题？

1. **解决“规范只是口头建议”的问题**：旧版素材库只存几句自然语言描述和伪代码 tokens，AI 在画原型和写代码时经常忽略；重构后，素材库输出**可执行的 `tokens.css` + `base.css` + 平台无关契约 `DESIGN.md`**。
2. **解决“预览和实际脱节”的问题**：旧版每套库各自写死一份互不相关的静态演示页，改了 tokens 预览不变；重构后，所有库共用同一套**统一组件展板（Specimen）**，实时注入该库 CSS，做到所见即所得。
3. **成为全流程单一视觉真相源**：选中素材库后可落盘到项目 `.spec/design-system/`，同时供**原型生成**与**编码研发（React / Vue / Flutter / 小程序等）**消费，确保从设计到上线视觉完全统一。

### 3. 上下游关系图

```mermaid
flowchart LR
  U["用户在素材库页<br/>选择 / 微调 / 导入规范包"] --> S["素材库仓库<br/>7套内置 + 自定义库"]
  S -->|"统一展板实时渲染"| P["所见即所得预览<br/>亮色 / 暗夜切换"]
  S -->|"prototype/syncDesignSystem"| DS[".spec/design-system/<br/>tokens.css + base.css + DESIGN.md"]
  DS -->|"CSS硬注入 + 门禁校验"| PROTO["原型模块<br/>生成活原型"]
  DS -->|"跨框架令牌映射"| DEV["编码研发阶段<br/>真实业务代码"]
```

---

## 第二部分：模块设计与核心原理

### 1. 设计边界与命名原则

- **纯视觉语言命名**：素材库名称只描述视觉与组件风格（如「现代微光」「经典规整」「复古窗体」），**绝不以业务用途命名**（如“商城”“企业后台”）。
- **适用场景归元数据**：适合/不适合哪些业务场景（如「数据后台」「零售商城」）统一放在 `suitability` 元数据中，供原型模块做自动推荐和错配提醒。

### 2. 一套素材库的 4 大核心交付物（借鉴 HeroUI v3 理念）

| 交付物 | 文件名 | 核心内容 | 使用方 |
| --- | --- | --- | --- |
| **单一设计令牌源** | `tokens.css` | 标准 CSS 自定义属性，原生包含亮色（`:root`）与暗夜（`[data-theme="dark"]`）两套语义变量（画布、表面、文字、边框、主强调色、语义色、圆角、控件高度、阴影、字体） | 展板预览、活原型、编码阶段跨框架令牌映射 |
| **基础组件样式层** | `base.css` | 基于上述语义变量编写的 `.ui-*` 基础类（Button `primary/secondary/tertiary/danger`、Input、Switch、Card、Chip、Table、Progress、Alert）及各库专属视觉覆盖 | 展板预览、活原型直接复用 |
| **平台无关组件契约** | `DESIGN.md` | 设计原则、语义层级、核心组件尺寸与交互状态规格、**明确反模式禁令（Don't）** | 原型设计师、架构师、编码 Agent、代码评审 |
| **适用性元数据** | `manifest.json` | 库 ID、名称、版本、信息密度、`suitability`（`bestFor` / `avoidFor`）、色板 | 自动推荐、错配检测、规范包导入导出 |

### 3. 内置 7 套纯视觉设计系统

所有内置库均原生支持**亮色 + 暗夜双主题**，且全部**响应式适配，不锁死 390px 桌面宽度**：

| 内置 ID | 中文名 | 英文参考名 | 核心视觉特征 | 兼容旧 ID |
| --- | --- | --- | --- | --- |
| `modern-glass` | 现代微光 | Modern Glass | 中大圆角（12–16px）、轻透玻璃层次、柔阴影、语义胶囊 | `heroui-glass`（默认） |
| `crisp-compact` | 经典规整 | Crisp Compact | 小圆角（4–6px）、紧凑高密（30px 控件）、1px 清晰边框、强表格对齐 | `enterprise-admin` |
| `minimal-linear` | 极简线性 | Minimal Linear | 黑白灰高对比、极细分割线、无阴影、大留白、单一克制强调色 | — |
| `soft-card` | 柔和卡片 | Soft Card | 大圆角浮起白卡（18px）、活力强调色、40px+ 友好触控、响应式卡片流 | `mobile-card` |
| `retro-winform` | 复古窗体 | Retro WinForm | 0px 直角、经典银灰表面、3D 凹凸斜切边框、海军蓝窗体标题条 | — |
| `pixel-8bit` | 像素风 | 8-Bit Pixel | 0px 硬直角、2px 实心描边、零模糊硬偏移投影（`4px 4px 0`）、等宽字体 | — |
| `rpg-fantasy` | RPG 奇幻风 | RPG Fantasy | 亮色羊皮纸 / 暗夜黑曜石、鎏金双层内嵌边框、衬线标题、宝石质感按钮 | — |

### 4. 统一组件展板与渐进披露定制

- **统一组件展板（Specimen）**：左侧点击任意素材库或切换右上角 **亮色 / 暗夜预览** 时，右侧始终渲染**完全同一份标准组件 DOM**，仅替换注入的 `tokens.css + base.css`。不同库的圆角、密度、配色、阴影、边框与暗夜对比度一目了然。
- **三段式资产查看**：右侧详情页提供三个 Tab——**组件预览**、**设计契约（DESIGN.md）**、**样式令牌（CSS）**（支持一键复制）。
- **渐进披露新建 / 复制微调弹窗**：
  - 默认只展示低门槛可视化控件：名称、主强调色预设色点、圆角几何（直角 / 小 / 中 / 大）、控件密度（紧凑 / 适中 / 宽松）以及实时迷你预览条；
  - 点击「高级：直接编辑 tokens.css 与 DESIGN.md」才展开代码编辑区；
  - 支持 JSON 规范包的导入与导出，方便团队共享设计系统。

---

## 第三部分：代码级详细设计

### 1. 文件与模块地图

| 层级 | 文件路径 | 核心职责 |
| --- | --- | --- |
| **Client · 数据与逻辑** | `packages/lcoder/client/src/prototype/libraries.ts` | `PrototypeLibrary` 模型、7 套内置库、`LEGACY_LIBRARY_ID_ALIASES`、`SHARED_SPECIMEN_BASE_CSS`、`buildSpecimenPreviewHtml`、`buildDesignSystemFiles`、`generateQuickTokensCss`、JSON 导入导出、`localStorage` 持久化与变更订阅钩子 |
| **Client · 管理页 UI** | `packages/lcoder/client/src/pages/prototype-library.tsx` | HeroUI 组件实现（`Button` / `Card` / `Chip` / `Modal` / `Tabs`）、左侧库列表、右侧三 Tab 资产视图与统一展板 `iframe`、渐进披露定制弹窗、JSON 导入导出 |
| **Client · 样式与文案** | `packages/lcoder/client/src/pages/workbench.css`、`locale-zh.ts`、`locale-en.ts` | 沿用 `index.css` 中性磨砂 Glass 皮肤与胶囊按钮；全量文案经 `t()` 走 i18n 门禁 |
| **Client · Remote 封装** | `packages/lcoder/client/src/prototype/remote.ts` | `syncDesignSystem(input, call?)` 浏览器侧窄 IPC 封装（参数包 `{ input }`） |
| **Desktop · IPC 白名单** | `packages/lcoder/desktop/src/link.ts` | `UNARY_ALLOWED` 放行 `'prototype/syncDesignSystem'` |
| **Kernel · 落盘实现** | `packages/lcoder/kernel/src/prototype/paths.ts`、`store.ts`、`types.ts`、`controller.ts` | `.spec/design-system/` 路径校验、`writeDesignSystemPack` 原子写、`@Remote syncDesignSystem` 宿主入口 |

### 2. 核心 TypeScript 数据模型

```ts
/** 适用性元数据：支撑自动推荐与错配检测。 */
export interface LibrarySuitability {
  readonly bestFor: readonly string[]
  readonly avoidFor: readonly string[]
}

/** 可执行组件素材库完整模型（兼容旧版字段）。 */
export interface PrototypeLibrary {
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly tags: readonly string[]
  readonly builtin: boolean
  readonly palette: readonly string[]
  readonly densityLabel: string
  /** 亮色 (:root) + 暗夜 ([data-theme="dark"]) 标准 CSS 变量。 */
  readonly tokensCss: string
  /** 叠加在 SHARED_SPECIMEN_BASE_CSS 之上的风格覆盖 CSS。 */
  readonly baseCss: string
  /** 平台无关组件契约（DESIGN.md 正文）。 */
  readonly designSpec: string
  readonly suitability: LibrarySuitability
  /** 兼容旧调用方的派生字段。 */
  readonly designTokens: string
  readonly componentGuidelines: string
  readonly previewHtml: string
  readonly updatedAt?: string | undefined
}
```

### 3. 旧版配置兼容与迁移

- 本地存储键保持 `lcoder.prototype.libraries.v1`（自定义库）与 `lcoder.prototype.default-library.v1`（默认库 ID）。
- `LEGACY_LIBRARY_ID_ALIASES` 负责在 `resolvePrototypeLibrary` 中自动映射历史 ID：
  - `heroui-glass` → `modern-glass`
  - `enterprise-admin` → `crisp-compact`
  - `mobile-card` → `soft-card`
- 旧版已保存的自定义库若缺少 `tokensCss` / `designSpec` 字段，读取时自动回退派生默认值，不丢失历史数据。

### 4. 工作区落盘结构与 Remote 契约

#### 4.1 `.spec/design-system/` 目录布局

```text
<workspace>/.spec/design-system/
├── tokens.css           # 单端模式（portal = 'default'）
├── base.css
├── DESIGN.md
├── manifest.json
├── user/                # 双端模式用户端（portal = 'user'）
│   ├── tokens.css
│   ├── base.css
│   ├── DESIGN.md
│   └── manifest.json
└── admin/               # 双端模式管理端（portal = 'admin'）
    ├── tokens.css
    ├── base.css
    ├── DESIGN.md
    └── manifest.json
```

#### 4.2 宿主 `@Remote syncDesignSystem` 契约
- **入参（`PrototypeSyncDesignSystemInput`）**：
  - `sessionId: string`（用于定位当前项目工作区）
  - `portal?: 'default' | 'user' | 'admin'`（白名单严格校验，严防路径穿越）
  - `libraryId: string`、`libraryName: string`
  - `tokensCss: string`、`baseCss: string`、`designSpec: string`、`manifestJson: string`
- **写入保障**：通过 `store.ts` 内 `writeAtomic`（先写 `.tmp-*` 临时文件再 `renameSync`）逐文件原子落盘，避免并发读取半截文件。
- **返回值（裸业务对象）**：`{ readonly dir: string; readonly files: readonly string[] }`；失败一律抛 `RemoteError`（如 `PROTOTYPE/NO_WORKSPACE`、`PROTOTYPE/INVALID_PORTAL`），不双重包裹 `{ ok, value }`。

### 5. 交互原型与测试验收点

- **视觉与交互参考原型**：`tmp/ui-prototypes/prototype-library.html`
- **核心单测覆盖点**：
  - 7 套内置库全部包含 `:root` 与 `[data-theme="dark"]` 语义变量且无 `max-width: 390px` 锁死；
  - `LEGACY_LIBRARY_ID_ALIASES` 兼容解析；
  - `buildSpecimenPreviewHtml` 亮/暗展板渲染与 `buildDesignSystemFiles` 四文件生成；
  - JSON 规范包导入导出往返与非法内容拦截；
  - `writeDesignSystemPack` / `syncDesignSystem` 落盘到默认目录及 `user/`、`admin/`，并拦截非法 `portal`。
