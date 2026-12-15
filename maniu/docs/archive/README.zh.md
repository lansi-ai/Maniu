# 历史归档索引（archive）

[English](README.md) | 中文

本目录保存已完成或被取代文档的历史快照，只用于追溯，不进入默认 AI 阅读清单，不参与当前权威判断。当前规则见 [PROJECT-RULES.zh.md](../../../docs/PROJECT-RULES.zh.md)，当前文档地图见 [maniu/docs/README.zh.md](../README.zh.md)，当前进度见 [tasks.yaml](../../../docs/tasks.yaml)。

## 目录职责

统一索引 `maniu/docs/archive/` 下的全部归档条目，记录文档名称、原路径、目标路径、归档原因、历史背景或原始状态、归档时间、替代文档与未解决事项；归档子目录不再单独建 README。

## 存放范围与禁止事项

- 应放入：已完成、已被正式文档替代或仅作历史证据的文档快照。
- 不应放入：仍有效的正式设计、规则、流程或未完成工单；未完成任务不得归档。
- 历史原文尽量不改；移动到归档位置后仅做必要相对链接修复，修复记录见下方「链接修复记录」。

## 归档条目

| 文档名称 | 目标路径 | 原路径 | 归档原因 | 历史背景 / 原始状态 | 归档时间 | 替代文档 | 未解决事项 |
|---|---|---|---|---|---|---|---|
| T-187 S1：客户端自研的第一条竖切 | [client/s1.md](client/s1.md) | `maniu/s1.md` | T-187 客户端自研首条竖切已被正式客户端取代 | 正文未声明状态；内容为 T-187 首条竖切实现记录 | 2026-12-15 | [packages/maniu/client/README.zh.md](../../../packages/maniu/client/README.zh.md)、[packages/maniu/desktop/README.zh.md](../../../packages/maniu/desktop/README.zh.md) | 构建与启动入口已改指向 `maniu/RUN.md`；历史端口与探针命令仅作追溯 |
| 客户端 M4 切换方案（T-194） | [client/client-cutover-plan.md](client/client-cutover-plan.md) | `maniu/client-cutover-plan.md` | T-194 M4 切换方案已执行到新客户端结构，方案稿归档 | 自述「状态：方案稿」，只做设计与验收口径；parity 共 57 项：已验 26 / 未验 25 / 阻塞 6 | 2026-12-15 | [docs/desktop-release.zh.md](../../../docs/desktop-release.zh.md)、[client-rewrite-plan.md](client/client-rewrite-plan.md) | 历史方案，尚有未闭环事项，不作为当前实施依据；后续进度以 `docs/tasks.yaml` 为准。2026-12-15 核对：T-80/T-81/T-82 均为 todo，只覆盖 macOS 适配与未签名打包、COS 与 CDN 发布回滚、签名与公证；parity 的 6 项阻塞与 25 项未验不由这三个任务承接，缺口清单已提交用户确认，未登记为完成 |
| 客户端自研架构方案（T-184） | [client/client-rewrite-plan.md](client/client-rewrite-plan.md) | `maniu/client-rewrite-plan.md` | T-184 客户端自研架构方案已完成主要落地，历史方案归档 | 自述「状态：方案稿，等用户 Sign-off」；方向由用户 2026-11-14 拍板 | 2026-12-15 | [packages/maniu/client/README.zh.md](../../../packages/maniu/client/README.zh.md)、[packages/maniu/desktop/README.zh.md](../../../packages/maniu/desktop/README.zh.md) | 历史方案，尚有未闭环事项，不作为当前实施依据；后续进度以 `docs/tasks.yaml` 为准。§9.2 未验项未逐项核对承接（已核：宿主-only profile 启动 T-186/T-197、打包称重 T-197、偏好持久化 T-190/T-193/T-406、重启历史 T-192）；其余缺口清单已提交用户确认，未登记为完成 |
| Windows 打包链（T-197 C3） | [release/windows-packaging.md](release/windows-packaging.md) | `maniu/windows-packaging.md` | T-197 C3 Windows 打包链操作已合并进现行发布文档 | 自述首版未签名打包链已落地；首版不带自动更新（`publish` 为 `null`） | 2026-12-15 | [docs/desktop-release.zh.md](../../../docs/desktop-release.zh.md) | 首版限制保留原文；`packages/maniu/desktop/scripts/package-win.mjs` 注释仍引用旧路径（受保护脚本未改，残留待后续授权清理） |
| Maniu desktop release | [release/desktop-release.en-original.md](release/desktop-release.en-original.md) | `docs/desktop-release.md` | 发布文档重写并与 windows-packaging 合并前保留完整英文原文 | 正文未声明状态；为发布文档重写并合并 windows-packaging 前的英文原文 | 2026-12-15 | [docs/desktop-release.zh.md](../../../docs/desktop-release.zh.md)（中文权威；英文镜像为 `docs/desktop-release.md`） | 原文中失效的旧壳文件路径未重写；仅做归档位置链接修复 |
| LCoder 漂移审计（2026-11-07） | [audits/audit-2026-11-07-drift.md](audits/audit-2026-11-07-drift.md) | `docs/audit-2026-11-07-drift.md` | T-86 漂移审计快照，已完成并触发 T-88 等修正 | 自述为结论快照，所有行号与状态以 2026-11-07 提交快照为准 | 2026-12-15 | 无单一替代文档；相关规则见 [PROJECT-RULES.zh.md](../../../docs/PROJECT-RULES.zh.md) | 审计发现项已部分修正；未逐条重核；`scripts/translation-pairing.manifest.json` 中旧 excluded 条目未改（门禁清单，残留） |
| LCoder 主流程设计审查（只读） | [audits/main-flow-review-2026-11-26.md](audits/main-flow-review-2026-11-26.md) | `maniu/main-flow-review-2026-11-26.md` | 2026-11-26 主流程只读设计审查快照 | 自述审查日期 2026-11-26，基线为 T-335 收口后的 `lcoder/main` | 2026-12-15 | 无；修复项以 [tasks.yaml](../../../docs/tasks.yaml) 为准 | P0 #1（状态推进入口）与 P0 #2（file_edit 写 .spec）已有后续实现；其余 P0/P1 未逐项核对台账；开放项需按 `docs/tasks.yaml` 追踪 |
| LCoder main-flow design read-only review | [audits/main-flow-design-review.md](audits/main-flow-design-review.md) | `docs/main-flow-design-review.md` | 较早的主流程设计只读评审快照 | 自述评审日期 2026-11-26，纯只读分析，未改动代码 | 2026-12-15 | 无；与 2026-11-26 审查并列供追溯 | 与 11-26 审查的结论关系未合并；原中文版见同目录 `main-flow-design-review.zh.md`（从剪枝前历史恢复） |
| LCoder 主流程设计只读评审 | [audits/main-flow-design-review.zh.md](audits/main-flow-design-review.zh.md) | `docs/main-flow-design-review.zh.md` | 原中文版本已被剪枝删除，随英文审查快照一并恢复 | 自述评审日期 2026-11-26，纯只读分析，未改动代码；由剪枝前历史恢复 | 2026-12-15 | 同文件英文版 [main-flow-design-review.md](audits/main-flow-design-review.md) | 恢复自剪枝前历史版本，未按 2026-12-15 代码复核结论 |
| Maniu 全生命周期场景与代码覆盖度审计 | [audits/requirement-and-prototype-coverage.md](audits/requirement-and-prototype-coverage.md) | `maniu/requirement-and-prototype-scenarios.md` | 覆盖度审计与批次收口路线图为历史快照，正式流程基线已拆出 | 自述为完整场景基线与工程验收清单，逐项标注 ✅ 已覆盖 / 🟡 待落地 / ❌ 缺口 | 2026-12-15 | [product/lifecycle-scenarios.md](../product/lifecycle-scenarios.md) | 93 项覆盖结论为当时快照，未按 2026-12-15 代码重核；其中 A6/A7/C3/H1–H3/I5/J6/K5/L5–L7/M6 等缺口需按 `docs/tasks.yaml` 重新核对 |
| LCoder（慢牛 Maniu）建议演进产品设计全景报告（To-Be 理想蓝图） | [product/product-report-evolution.md](product/product-report-evolution.md) | `maniu/product-report-evolution.md` | 演进报告已完成提炼：Phase 1 进正式规则，未开始阶段进 roadmap | 自述「状态：全盘演进指导报告（2026-11-22 修订定稿）」 | 2026-12-15 | [product/requirement-change-triage.md](../product/requirement-change-triage.md)、[roadmap/evolution-roadmap.md](../roadmap/evolution-roadmap.md) | Phase 3a-1/3a-2/2/3b 对应 T-306–T-309 仍为 `todo`；已批准范围以台账与用户后续确认为准 |
| LCoder（慢牛 Maniu）现有产品设计全景报告（As-Is 现状基线） | [product/product-report-current.md](product/product-report-current.md) | `maniu/product-report-current.md` | 2026-11-21 现状全景报告快照 | 自述「状态：现状基线报告（2026-11-21）」，基于当时已落地代码 | 2026-12-15 | 现行产品定义见 [docs/prd-and-design.zh.md](../../../docs/prd-and-design.zh.md) | 现状数字与角色数已过期；`main-flow-review-2026-11-26.md` 对其引用已更新路径 |
| Maniu project rules (PROJECT-RULES) | [engineering/PROJECT-RULES.en-original.md](engineering/PROJECT-RULES.en-original.md) | `docs/PROJECT-RULES.md` | 规则中文权威化与同步镜像改造前保留完整英文原文 | 正文未声明状态；为规则中文权威化与同步镜像改造前的英文原文 | 2026-12-15 | [docs/PROJECT-RULES.zh.md](../../../docs/PROJECT-RULES.zh.md)（权威；英文镜像为 `docs/PROJECT-RULES.md`） | 原文与中文版差异（如棘轮门禁条款）已按同步镜像处理；仅做归档位置链接修复 |
| Profile 裁剪减重（T-177） | [engineering/profile-slice.md](engineering/profile-slice.md) | `maniu/profile-slice.md` | T-177/T-178 profile 裁剪调研与接入证据已完成 | 自述阶段一与阶段二均已完成，结论以「阶段二实测」一节为准 | 2026-12-15 | 无单一替代文档；现行 profile 源见 `maniu/desktop-profile.patch.yml` | T-184 后客户端收益被新客户端取代，宿主裁剪仍有效；`maniu/scripts/profile-slice.mjs` 与 `maniu/desktop-profile.slice.yml` 中旧路径文字未改（受保护脚本/配置，残留） |
| Core set 裁剪调研（T-179） | [engineering/core-set-slice.md](engineering/core-set-slice.md) | `maniu/core-set-slice.md` | T-179 core set 裁剪调研快照（调研不等于实施） | 自述「状态：调研完成。未执行打包、未删除任何包」 | 2026-12-15 | 无；载荷裁剪决策见 [UPSTREAM-BASELINE.md](../../../maniu/UPSTREAM-BASELINE.md) §3 与 [payload-cut.md](engineering/payload-cut.md) | 文中「未做真实打包称重」等未验项保持历史口径；后续剪枝波次是否覆盖候选未逐项核销 |
| 宿主-only profile 启动实验（T-186） | [engineering/host-only-profile.md](engineering/host-only-profile.md) | `maniu/host-only-profile.md` | T-186 宿主-only profile 启动实验快照 | 自述「状态：实验完成。结论是可行」 | 2026-12-15 | 无；现行装配源见 `maniu/base-host.cordis.yml`、`maniu/host-only-*.yml` | 保留实验复现与未验项；实验时的 profile 行数已随后续装配变化，不保证复现 |
| Office 与 Python 载荷裁剪（T-183） | [engineering/payload-cut.md](engineering/payload-cut.md) | `maniu/payload-cut.md` | T-183 Office 与 Python 载荷裁剪已落地并验证，记录归档 | 自述「状态：已落地并验证」，基线取自 2026-11-11 构建产物 | 2026-12-15 | [UPSTREAM-BASELINE.md](../../../maniu/UPSTREAM-BASELINE.md) §3 | 文中旧壳文件路径为历史原文；首次称重基线保留 |
| 包闭包审计（T-109） | [engineering/closure-audit.md](engineering/closure-audit.md) | `maniu/closure-audit.md` | T-109 包闭包只读审计快照 | 正文未声明状态；为剪枝前的包闭包只读审计 | 2026-12-15 | 无；裁剪清单见 `maniu/pruned-packages.json` | 审计数字为剪枝前口径；后续剪枝与引擎升级未回填 |
| 决策适配器 spike：岗位分配建议层（2026-11-08） | [engineering/spike-2026-11-08-decision-adapter.md](engineering/spike-2026-11-08-decision-adapter.md) | `docs/spike-2026-11-08-decision-adapter.md` | T-90 决策适配器调研 spike，结论已落地为 T-91/T-92 本地建议层 | 自述代码基线为 2026-11-08 的 T-89 数据面；结论逐条标「已证」或「未验」 | 2026-12-15 | 无；建议层实现与权威边界见 `packages/maniu/kernel/src/kernel/surface.ts`、[docs/prd-and-design.zh.md](../../../docs/prd-and-design.zh.md) | 4 处指向已删除 `packages/maniu/workspace/src/client/scheduling.ts` 的旧链接保留为历史断链；`translation-pairing.manifest.json` 中旧 excluded 条目未改（门禁清单，残留） |
| T-242 / T-243 真机验收报告（2026-11-17） | [acceptance/acceptance-20261117.md](acceptance/acceptance-20261117.md) | `maniu/acceptance-20261117.md` | T-242/T-243/T-249/T-250 等真机验收报告归档 | 自述为 2026-11-17 真机验收报告 | 2026-12-15 | 无；未验项以 [tasks.yaml](../../../docs/tasks.yaml) 为准 | 开放缺陷、未验项与人工复核项保留原文，未回填后续状态 |
| 慢牛（LCoder）产品设计 / 根因诊断 / 出单窗口启动提示词 | [ai/design-window-prompt.original.md](ai/design-window-prompt.original.md) | `docs/design-window-prompt.md` | 迁移并重写为 `maniu/docs/ai/design-window-prompt.md` 前保留完整原文 | 自述为 LCoder 时期提示词，含已改名的 `lcoder/` 路径与本机绝对路径；治理时为未跟踪工作副本（32 行），未入库 | 2026-12-15 | [maniu/docs/ai/design-window-prompt.md](../ai/design-window-prompt.md) | 原文「已移除 `packages/experimental/`」等表述按 2026-12-15 代码已不成立，仅作历史追溯；工作副本未留存哈希，正文按最后一次入库版本恢复；原文无相对链接，未做链接修复 |

## 待归档（暂留原位，受保护引用未解除）

| 原路径 | 计划目标 | 现状与阻塞 | 未解决事项 |
|---|---|---|---|
| `docs/active-context.md` | `maniu/docs/archive/active-context.md` | 根 `AGENTS.md` 引用旧路径，按 2026-12-15 决定暂留原位不搬迁 | 有效决策已核对并入 [docs/prd-and-design.zh.md](../../../docs/prd-and-design.zh.md) 与 [PROJECT-RULES.zh.md](../../../docs/PROJECT-RULES.zh.md)；开放事项与下一步已录入 [tasks.yaml](../../../docs/tasks.yaml) T-473–T-478；原文头顶已标注历史状态 |

## 链接修复记录

- 归档文档因目录层级变化，仅重算相对链接目标，不改正文语义：`audit-2026-11-07-drift.md` 的 9 处、`spike-2026-11-08-decision-adapter.md` 的仓库与 `.spec` 路径、`main-flow-review-2026-11-26.md` 的 `product-report-current` 路径、`core-set-slice.md` / `profile-slice.md` / `windows-packaging.md` 的旧根相对路径字符串。
- `PROJECT-RULES.en-original.md` 与 `desktop-release.en-original.md` 为原文快照，仅把链接目标改到归档后仍可解析的位置。
- `desktop-release.zh.md` 与 `main-flow-design-review.zh.md` 从剪枝前历史版本恢复，前者经更新后作为中文权威，后者作为历史中文版并列归档。
- 同目录互相引用（`client-cutover-plan.md` ↔ `client-rewrite-plan.md`、`payload-cut.md` ↔ `core-set-slice.md`、`prototype-module-design.md` ↔ `design-system-library-design.md`）迁移后仍相互解析。

## 阅读时机与维护规则

- 仅在追溯历史决策、复现旧实验或核对审计证据时读取本目录；不得作为当前规范引用。
- 新增归档条目必须在同一变更中更新本表；归档前确认任务已完成、有效决策已迁移，并为开放问题保留可追溯入口。
- 未完成任务、未批准方案或无法核实状态的文档不得归档；先保留原位并在本表登记。
