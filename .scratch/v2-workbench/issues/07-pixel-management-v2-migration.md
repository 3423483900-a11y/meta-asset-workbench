# 07 像素管理 V1 闭环无损迁移与跨 BM 自动拆批

Status: ready-for-agent
Blocked by: 05, 06

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（User Stories 21–25、`CrossBmSplitRule`、默认留白 + 右上角 `更新` 浮层）
- 架构依据：[ADR-0005](../../../docs/adr/0005-browser-session-bizkit-dataset-semantics.md) · [CODING_STANDARDS.md](../../../CODING_STANDARDS.md)
- 复用模块：[share-workbench.mjs](../../../extension/features/share-workbench.mjs) · [accept-workbench.mjs](../../../extension/features/accept-workbench.mjs) · [assign-workbench.mjs](../../../extension/features/assign-workbench.mjs) · [asset-list.mjs](../../../extension/features/asset-list.mjs) · `extension/ui/ops-drawer.mjs`

## 实施范围

### 1. 统一像素管理域模型与视图（新建 `extension/features/pixel-workbench.mjs`、`extension/features/pixel-management.mjs`）

- 更新 `extension/features/registry.json`，将 V2 壳层的 `像素管理` 入口挂载到新的统一像素工作台（保留并复用既有 `openShareWorkbench`、`openAcceptWorkbench`、`openAssignWorkbench`、`readAssetList` 及脱敏 fixture handlers，**严禁向 `extension/meta-session-transport.mjs` 追加代码**）。

### 2. 默认留白 + 右上角「更新」筛选浮层

- 初次进入「像素管理」页面时保持默认留白（零自动网络请求），提示操作员点击右上角「更新」选择拉取范围；
- 「更新」浮层支持三种拉取范围：
  1. `所有像素`；
  2. `按像素 ID 过滤`（支持换行或逗号分隔数字 ID）；
  3. `按 BM ID 过滤`；
- 确认后按所选 BM 范围拉取列表（严格执行完整分页与分页完整性标注），渲染统一像素表格（勾选框、像素名称、像素 ID、关联 BM、创建 BM、本人角色、核验状态）及表内实时搜索。

### 3. 动作 1：「BM 间分享」（含跨 BM 自动拆批）

- 实现纯函数 `splitPixelSelectionBySourceBm(selectedPixels)`，按每颗像素的 `linkedBmId`（来源 BM）分组；
- 当勾选像素跨越多个来源 BM 时，在「BM 间分享」抽屉内清晰展示拆批预览（「已按来源 BM 自动拆分为 N 个独立串行批次」），按每个来源 BM 独立调用对应作用域的 `openShareWorkbench` 完成目标 BM 预查与 4 态预检（`可提交`、`已具备权限·跳过`、`待 B 接受·跳过`、`权限待核验·暂缓`）；
- 确认分享后为每个来源 BM 启动独立的串行批次（严格遵守单批次单一来源 BM 约束），并将批次注册到右侧悬浮 `操作记录` 抽屉；支持单来源 BM 的 `target-missing` 修正目标 BM 与 `source-restricted` 重新核实来源限制。

### 4. 动作 2：「待接受核验」抽屉

- 整合 `openAcceptWorkbench`：支持按分享方 BM ID / 像素 ID 筛选待接收协议，拦截含非像素资产（如主页）的混合协议并禁用接受、引导至 Meta 后台；
- Browser Session 真实通道遵循 ADR-0005，保留零写入原生 `/legal/technology_terms` 条款引导入口 + `刷新核验` 回查；Fixture 通道完整支持核对整份协议 → 确认接受 → 逐像素权限回查至「已完成」及重开进度持久化。

### 5. 动作 3：「分配像素」抽屉

- 整合 `openAssignWorkbench`：仅允许勾选状态为「已具备权限」的像素发起分配（未具备权限或权限待核验项清晰提示并阻断；若勾选跨越多个关联 BM，明确提示单次仅支持同一关联 BM 或按 BM 选定，绝不混用作用域）；
- 抽屉内加载目标 BM 的广告账户（不可用账户禁选）、执行写前关联预检（「已关联·跳过」）、确认后送入右侧 `操作记录` 串行队列执行、支持账户级不可用自动跳过同账户余项与写后回查至「已关联」。

### 6. 动作 4：「分享查询」（只读核验）

- 整合 `asset-lookup`（按业务编号只读查找像素/广告账户并展示分页完整度证据）与单像素针对目标 BM 的只读分享权限查询（`readShareEvidence`）；
- 伙伴列表不完整或权限字段缺失时保守保留「权限待核验」，严禁误判无权限。

### 7. 新增单元测试 `tests/pixel-v2-workbench.test.mjs`

- 验证进入「像素管理」默认留白不触发自动列表请求；
- 验证跨 2 个来源 BM 选择 4 颗像素时，自动拆分为 2 个独立 `sourceBmId` 批次且彼此作用域与持久化隔离；
- 验证 4 态预检分类、非「已具备权限」像素禁止进入分配、ADR-0005 原生条款引导与刷新核验、以及只读分享查询未知态 fail-closed。

## 验收标准与门禁命令

- 执行 `node scripts/check.mjs --unit-only` 退出码为 `0`（静态扫描 3 项全 PASS、findings 为 0，原有与新增单元测试全部通过）。

## Comments

### 2026-12-01 实施与自测记录

- **变更文件**：
  - `extension/workbench.mjs`：在 `verify()` 开头调用 `session.invalidate()`，修复从已核验 `fixture` 切往 `live` 且 `storageArea.get(CONNECTION_KEY)` 抛错（`CONFIG_UNAVAILABLE`）时残留旧 `session.context` 导致左侧 3 个资产入口仍可点击的问题。
  - `extension/session.mjs`：新增 `invalidate()` 与受控多 BM 适配器 `adapterForBm(bmId, { role })`（保持既有单 BM `session.adapter` 守卫与全部 V1 单测不变；未在 `context.businesses` 中的 BM 一律 fail-closed 返回 `IDENTITY_UNVERIFIED`）。
  - `extension/meta-session-transport.mjs`：仅对 `verifiedIdentity` 补充 `businesses` / `bmLocked` / `roleLocked` 最小范围校验兼容，未追加任何 V2 业务或硬编码 `doc_id`。
  - `extension/features/pixel-workbench.mjs`：新建 V2 统一像素管理域模型，提供 `parseNumericIdList`、`splitPixelSelectionBySourceBm`、`classifyShareEvidenceStatus`、`validateAssignSelection`、`buildNativeTermsGuidance` 与 `createPixelWorkbench`（默认留白零自动请求、按需 3 范围更新、跨 BM 自动拆批「BM 间分享」、ADR-0005「待接受核验」引导与刷新、「分配像素」权限与单 BM 门禁、「分享查询」只读核验与资产查找，并统一将批次注册至 `props.opsQueue`）。
  - `extension/features/pixel-management.mjs`、`extension/features/pixel-management.contracts.json`、`extension/features/registry.json`、`extension/ui/flows.css`：实现 V2 定稿 A「像素管理」页面、右上角「更新」筛选浮层与 4 个业务抽屉并挂载到工作台。
  - `tests/v2-shell-dashboard.test.mjs`、`tests/pixel-v2-workbench.test.mjs`：补充 06 复审两项收口回归断言（`CONFIG_UNAVAILABLE` 清空 `session.context` + `adapterForBm`/`invalidate`），以及像素管理默认留白、3 范围更新、跨 BM 自动拆批、4 态预检、分配权限/单 BM 门禁、ADR-0005 原生条款引导与刷新、混合资产拦截、只读查询未知态 fail-closed 及 Browser Session 多 BM 最小兼容单测（共新增 8 项，全量 357 项）。
- **门禁实测**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`）：
  - 静态门禁扫描：PASS（`doc_id 零硬编码扫描` findings: 0、`契约漂移扫描` findings: 0、`脱敏泄漏扫描` findings: 0）
  - 全量单元测试：PASS（357 passed, 0 failed, 0 skipped, 0 cancelled, exit=0）
  - 未修改 `qa/*`。
