# 06 V2 纯黑白暗黑 4 入口壳层、仪表盘诊断复制与右侧操作记录底座

Status: ready-for-agent
Blocked by: 01, 02, 03, 04

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（§2 视觉与交互定稿 A、§3 模块拆分、User Stories 1–6 & 26）
- 视觉参考（仅供抽取色板与布局，严禁复制原型里的旧邀请链接正则等已修正缺陷）：`.scratch/v2-ui-prototype/{index.html,styles.css,state.js,app.js}`
- 关联模块：[workbench.html](../../../extension/workbench.html) · [workbench.mjs](../../../extension/workbench.mjs) · [shell.css](../../../extension/shell.css) · [flows.css](../../../extension/ui/flows.css) · [session.mjs](../../../extension/session.mjs) · [session-diagnostics.mjs](../../../extension/session-diagnostics.mjs) · [batch-queue.mjs](../../../extension/batch-queue.mjs) · [fixture.json](../../../extension/config/fixture.json)

## 实施范围

### 1. 纯黑白极简暗黑视觉重构（定稿 A）

重构 `extension/shell.css` 与 `extension/ui/flows.css`：

- 采用定稿 A 暗黑令牌：`color-scheme: dark`，`--bg-canvas: #0c0c0c`、`--bg-sidebar: #101010`、`--bg-surface: #151515`、`--accent: #ededed`（主按钮配 `#111111` 文字）、左侧选中竖条 `#ededed`、细边框 `rgba(255, 255, 255, 0.08)`，辅以低饱和绿/琥珀/红语义徽章。
- 100% 使用系统本地字体与本地 SVG/CSS 图形，严禁任何外部 CDN 请求。

### 2. 4 入口工作台壳层与仪表盘（`extension/workbench.html`、`extension/workbench.mjs`）

1. **左侧导航严格收敛为 4 项**：
   - `仪表盘` + 分组「核心资产管理」下的 `BM 管理`、`主页管理`、`像素管理`；
   - 左下角常驻当前 FB 账号与模式状态卡（点击可回到仪表盘）；
   - 彻底取消面向操作员的全局 A/B 端手动切换与单一 BM 锁定，改为以当前登录 FB 账号为中心的多 BM 上下文。
2. **仪表盘视图**：
   - 集中展示当前 FB 账号名称/ID、关联 BM 数量、身份核验状态徽章、上次核验时间与「重新核验」按钮；
   - 数据来源切换：真实模式（Browser Session）与测试模式（Fixture）；测试模式下保留测试身份与核验场景（`verified` / `history` / `missing` / `expired` / `unknown-bm`）选择控件，支撑离线自动化与 Chrome QA；
   - 清晰呈现通道状态与配置故障（如 `CONFIG_UNAVAILABLE`），身份未核实时禁用 3 个资产管理入口；
   - 新增 **「复制脱敏诊断摘要」** 按钮：调用 `extension/session-diagnostics.mjs` 的 `buildSanitizedDiagnosticsSummary(snapshot)` 生成纯数值/布尔/受控枚举 JSON 并写入剪贴板（带复制状态反馈与「不含凭证与明文身份」提示）。
3. **资产页面默认留白框架**：
   - `BM 管理` 与 `主页管理` 在 Wave 1 提供符合 V2 布局规范的默认留白框架（顶栏标题、右上角「更新」按钮占位、清晰的「Wave 2 / Wave 3 接入中」只读空态提示，零虚假写入）；
   - `像素管理` 路由挂载点由票 `07` 接入。

### 3. 会话上下文向后兼容（`extension/session.mjs`、`extension/config/fixture.json`）

- 保持 `WorkbenchSession` 对现有全部 V1 单元测试（`tests/workbench.test.mjs`、`tests/session-*.test.mjs`、`tests/share-workbench.test.mjs` 等）100% 向后兼容，继续支持 `{ role, bmId }`；
- 在 `context` 中暴露当前账号关联的 `businesses` 列表及派生单 BM 执行上下文的轻量辅助方法，供 Wave 1 跨 BM 像素操作与后续 Wave 2 BM 管理使用。

### 4. 右侧悬浮 `操作记录` 耳标与统一队列抽屉（新建 `extension/ui/ops-drawer.mjs`）

- 页面右侧常驻悬浮耳标按钮「操作记录」（带当前运行中/暂停批次数徽标），跨 4 个视图随时可展开/收起滑出抽屉；
- 聚合展示当前 `mode + accountId` 下已挂载的各 `bmId` 作用域 `openBatchQueue` 实例（底层严格保持 `mode + accountId + bmId` 持久化与 Web Lock 隔离，绝不混用作用域）；
- 展示每批的来源 BM 标签、操作类型、批次状态（`running` / `paused` / `target-missing` / `source-restricted` / `finished` / `abandoned`）、暂停原因与 `retryAt` 等待时间、逐项状态明细，以及 `暂停`、`继续`（恢复前先回查 `结果待核验` 项）、`回查结果`、`修正目标 BM`、`放弃未执行项`、`重新核实来源限制` 操作。

### 5. 新增单元测试 `tests/v2-shell-dashboard.test.mjs`

- 验证仪表盘脱敏诊断快照组装仅包含允许字段（`credentialsIncluded === false`，过滤凭证与明文账号/邮箱/长数字 ID）；
- 验证 `ops-drawer` 队列聚合器能跨多个 `bmId` 展示同账号批次、切换 `accountId` 或 `mode` 时严格隔离清空，并准确统计运行中/暂停批次数；
- 验证 `WorkbenchSession` 多 BM 上下文扩展不破坏既有 A/B 身份核验与平台暂停语义。

## 注意事项与防坑

- 本票落地期间 `node scripts/check.mjs --unit-only` 必须 100% 通过；6 组 Chrome 隔离 QA 脚本的 V2 控件适配统一在票 `08` 完成。
- 严禁修改 `extension/meta-session-transport.mjs`。

## 验收标准与门禁命令

- 执行 `node scripts/check.mjs --unit-only` 退出码为 `0`（静态扫描 3 项全 PASS、findings 为 0，原有与新增单元测试全部通过）。

## Comments

### 2026-12-01 实施与自测记录

- **变更文件**：
  - `extension/shell.css`：按原型定稿 A 重构为纯黑白暗黑视觉（`color-scheme: dark`、`#0c0c0c` 画布、`#101010` 侧边栏、`#151515` 表面、`#ededed` 主强调色与左侧选中竖条、`#111111` 主按钮文字、细边框 `rgba(255, 255, 255, 0.08)` 与低饱和语义徽章），100% 本地系统字体，零外部请求。
  - `extension/ui/flows.css`：同步迁移功能抽屉、表格、进度卡、表单控件至定稿 A 暗黑令牌，并新增右侧悬浮「操作记录」耳标与统一抽屉样式。
  - `extension/workbench.html`、`extension/workbench.mjs`：收敛左侧导航为严格 4 项（`仪表盘` + `核心资产管理` 下的 `BM 管理`、`主页管理`、`像素管理`）及左下角账号状态卡；彻底移除全局 A/B 手动切换与单一 BM 锁定；仪表盘集中展示账号/BM 数量/核验状态/上次核验时间/通道状态与 `CONFIG_UNAVAILABLE` 故障提示，新增「复制脱敏诊断摘要」接入 `buildSanitizedDiagnosticsSummary`，`BM 管理`/`主页管理` 提供默认留白框架。
  - `extension/ui/ops-drawer.mjs`：新建 `createOpsQueueAggregator` 与 `createOpsDrawer`，提供右侧悬浮「操作记录」耳标及统一串行队列抽屉，按 `mode + accountId` 聚合多 `bmId` 批次并严格隔离作用域，支持暂停、恢复前先回查、回查结果、修正目标 BM、放弃未执行项与重新核实来源限制。
  - `extension/session.mjs`、`extension/config/fixture.json`：保持 `WorkbenchSession` 对 V1 全部单测 100% 向后兼容，新增 `normalizeBusinesses`、`deriveBmContext`、`session.businesses`、`session.contextForBm` 与 `context.forBm` 多 BM 辅助能力。
  - `tests/v2-shell-dashboard.test.mjs`：新增仪表盘脱敏诊断快照、`ops-drawer` 多 BM 聚合与作用域隔离、`WorkbenchSession` 多 BM 兼容与定稿 A 静态约束单测（4 项）。
- **门禁实测**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`）：
  - 静态门禁扫描：PASS（`doc_id 零硬编码扫描` findings: 0、`契约漂移扫描` findings: 0、`脱敏泄漏扫描` findings: 0）
  - 全量单元测试：PASS（349 passed, 0 failed, 0 skipped, 0 cancelled，exit=0）
