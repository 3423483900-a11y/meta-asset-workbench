# 14 主页管理工作台：完整分页更新与个人批量授权

Status: ready-for-agent
Blocked by: 13

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（User Stories 16–19, 26、`4.5 主页管理与个人授权`、`4.7 分级防风控串行节奏与单批上限`）
- 视觉与规范：[CODING_STANDARDS.md](../../../CODING_STANDARDS.md) · [领域文档](../../../docs/agents/domain.md)
- 前置模块：[13-page-transport-crypto-and-personal-scope.md](13-page-transport-crypto-and-personal-scope.md) · [bm-workbench.mjs](../../../extension/features/bm-workbench.mjs) · [bm-management.mjs](../../../extension/features/bm-management.mjs)

> **兼容性红线**：**严禁修改 `extension/config/fixture.json`**、**`extension/meta-session-transport.mjs`** 与 **`qa/*`**。主页管理测试契约与夹具全部收敛于 `extension/features/page-management.contracts.json` 与 `extension/features/page-fixtures.mjs`。

## 实施范围

### 1. 主页管理测试契约与脱敏夹具（`extension/features/page-management.contracts.json`、`extension/features/page-fixtures.mjs`）

- 声明主页管理全部 `fixture` 读写测试契约（`listPages`、`readPageAdminPermissions`、`resolvePageTargetUser`、`switchPageProfile`、`reauthPagePassword`、`invitePagePersonalAdmin`、`cancelPageAdminInvite`、`removePagePersonalAdmin`）；
- 构造脱敏主页样本与场景夹具：覆盖个人主页/BM 主页双轨 ID、完整多页分页、UID / `profile.php?id=` / 用户名链接解析、密码重验（成功与密码错误）、`is_invite_sent === true` 与未知回执、`2136001` 安全验证熔断、四段名册与待处理授权撤销。

### 2. 主页管理域模型（`extension/features/page-workbench.mjs`）

- **默认留白与 3 范围按需更新**：
  - 初次进入零自动请求；右上角「更新」浮层支持 `所有主页`、`按主页 ID 过滤` 与 `按 BM ID 过滤`；拉取后支持按主页名称 / 内部 ID / Profile ID / 归属 BM 实时搜索，并回传 `reportLoadedCounts({ pages })`；
- **`parsePageAuthTargets(text)`**：
  - 支持纯数字 UID、`https://www.facebook.com/profile.php?id=...` 与用户名主页链接；去重并严格限制单次最多 **`5` 个**受权目标；
- **`page_auth` 个人批量授权串行队列（`adapterForPersonal()` + `PERSONAL` 作用域）**：
  - 默认明确标注授予「全部管理权限」；所选主页 × 目标受权人总任务单批上限 **`≤ 15` 项**、串行间隔 **`5–12 秒`**；
  - 每次提交前按每颗主页独立执行 `switchPageProfile` + 本地 `#PWD_BROWSER:5` 密码重验（`reauthPagePassword`）；
  - **凭证绝对隔离**：明文密码仅在内存用于即时重验，**严禁进入 `batch-queue` 持久化项、本地操作流水或脱敏诊断摘要**；受控「记住密码」仅通过 `createRememberedPasswordStore` 存取独立私有键，并提供一键「清除已记住密码」；
  - 仅当接口明确返回 `is_invite_sent === true` 时记为「已邀请，待接受」；遇 `2136001` 立即熔断暂停同身份队列并提示前往 Meta 原生页完成验证后恢复；
- **纯本地脱敏权限变更流水**：
  - 按 `mode + accountId` 隔离保存在本地存储，记录脱敏后的主页 ID/名称、受权目标脱敏摘要、结果状态与时间戳（零密码、零 Cookie/Token、零外部服务器依赖）；
- **`reattachPersistedQueues()`**：启动核验后自动检测并回挂持久化 `page_auth` 批次至 `props.opsQueue`（无记录时零额外请求）。

### 3. 主页管理 UI 与功能注册（`extension/features/page-management.mjs`、`extension/features/registry.json`）

- 遵循定稿 A 纯黑白暗黑视觉（复用 `shell.css` / `flows.css`）；
- **默认留白兼容性**：初次进入留白容器必须保留 `.wb-empty-state` 与文案「默认保持留白与零自动请求」（保持 `qa/chrome-smoke.mjs` 既有断言通过）；
- 提供右上角 `更新` 3 范围筛选浮层、表内搜索框、主页多选表格（分列展示主页名称、内部 ID / Profile ID、归属 BM、投放资格）与「授权」抽屉：
  - 页签 1「批量授权」：三步引导（① 确认所选主页与默认「全部管理权限」标注 → ② 输入最多 5 个受权人 → ③ 输入当前 FB 密码、可选「记住密码」与一键「清除已记住密码」→ 预览提交）；
  - 预留「管理员列表」与「权限变更记录」页签挂载点（供任务 `15` 接管）；
- 在 `extension/features/registry.json` 注册 `id: 'page'`，导出 `hydrateOpsQueues(props)`。

### 4. 新增单元测试 `tests/page-workbench.test.mjs`

- 验证默认留白零自动请求、3 范围更新、搜索与 `reportLoadedCounts({ pages })`；
- 验证 `parsePageAuthTargets`（UID / `profile.php?id=` / 用户名、>5 人拦截）与 `page_auth` 总任务 `>15` 拦截、`5–12s` 串行间隔；
- 验证每颗主页独立密码重验、`is_invite_sent !== true` 不得伪造成功、`2136001` 熔断、受控「记住密码」/「清除已记住密码」且持久化批次与本地流水零明文密码泄漏；
- 验证 `hydrateOpsQueues(props)` 启动自动回挂与无记录零请求。

## 验收标准与门禁命令

- 执行 `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`，退出码为 `0`（静态门禁 3 项全 PASS 且 `findings: 0`，全部既有与新增单元测试 100% 通过）。
- 交付时将变更文件清单与单测门禁输出追加至本票 `## Comments

### 实施交付与门禁验收（2026-12-01）

- **变更文件清单**：
  - [extension/features/page-management.contracts.json](../../../extension/features/page-management.contracts.json)：新建主页管理测试契约（`listPages`、`readPageAdminPermissions`、`resolvePageTargetUser`、`switchPageProfile`、`reauthPagePassword`、`invitePagePersonalAdmin`、`cancelPageAdminInvite`、`removePagePersonalAdmin`）。
  - [extension/features/page-fixtures.mjs](../../../extension/features/page-fixtures.mjs)：新建脱敏主页合成夹具，覆盖个人/BM 主页双轨 ID、完整多页分页、UID / `profile.php?id=` / 用户名链接解析与黑名单拦截、密码重验（成功 / 密码错误 / `2136001`）、`is_invite_sent === true` 与未知回执、`2136001` 熔断、四段名册（含分页未完整样本）及待处理邀请撤销。
  - [extension/features/page-workbench.mjs](../../../extension/features/page-workbench.mjs)：新建主页管理域模型，实现默认留白零自动请求、3 范围更新、搜索与 `reportLoadedCounts({ pages })`、`parsePageAuthTargets`（≤ 5 人去重）、`page_auth` 串行队列（`PERSONAL` 作用域、单批 ≤ 15 项、5–12s 间隔、每主页独立 `switchPageProfile -> reauthPagePassword`、严禁明文密码落盘、受控 `createRememberedPasswordStore` 读写与清除、严格核验 `is_invite_sent === true`、`2136001` 熔断）、纯本地脱敏权限变更流水（`page.audit.v1.<mode>.<accountId>`）及 `reattachPersistedQueues()`。
  - [extension/features/page-management.mjs](../../../extension/features/page-management.mjs)：新建主页管理 UI，保留 `.wb-empty-state` 与「默认保持留白与零自动请求」、提供右上角 3 范围更新浮层、表内搜索与双 ID 分列、三步引导「批量授权」抽屉及「管理员列表」「权限变更记录」预留挂载点，导出 `hydrateOpsQueues(props)` 与 `fixtureHandlers`。
  - [extension/features/registry.json](../../../extension/features/registry.json)：注册 `id: 'page'` 功能入口。
  - [tests/page-workbench.test.mjs](../../../tests/page-workbench.test.mjs)：新增 10 组单元测试覆盖全部验收标准。
  - 未修改 `extension/config/fixture.json`、`extension/meta-session-transport.mjs` 与 `qa/*`。
- **门禁命令**：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
  - 静态门禁扫描：`[PASS]`（`doc_id` 零硬编码 `findings: 0`、契约漂移 `findings: 0`、脱敏泄漏 `findings: 0`）
  - 全量单元测试：`[PASS]`（`tests 396`, `pass 396`, `fail 0`）
  - 退出码：`0``。

## Comments

### 实施交付与门禁验收（2026-12-01）

- **变更文件清单**：
  - [extension/features/page-management.contracts.json](../../../extension/features/page-management.contracts.json)：新建主页管理测试契约（`listPages`、`readPageAdminPermissions`、`resolvePageTargetUser`、`switchPageProfile`、`reauthPagePassword`、`invitePagePersonalAdmin`、`cancelPageAdminInvite`、`removePagePersonalAdmin`）。
  - [extension/features/page-fixtures.mjs](../../../extension/features/page-fixtures.mjs)：新建脱敏主页合成夹具，覆盖个人/BM 主页双轨 ID、完整多页分页、UID / `profile.php?id=` / 用户名链接解析与黑名单拦截、密码重验（成功 / 密码错误 / `2136001`）、`is_invite_sent === true` 与未知回执、`2136001` 熔断、四段名册（含分页未完整样本）及待处理邀请撤销。
  - [extension/features/page-workbench.mjs](../../../extension/features/page-workbench.mjs)：新建主页管理域模型，实现默认留白零自动请求、3 范围更新、搜索与 `reportLoadedCounts({ pages })`、`parsePageAuthTargets`（≤ 5 人去重）、`page_auth` 串行队列（`PERSONAL` 作用域、单批 ≤ 15 项、5–12s 间隔、每主页独立 `switchPageProfile -> reauthPagePassword`、严禁明文密码落盘、受控 `createRememberedPasswordStore` 读写与清除、严格核验 `is_invite_sent === true`、`2136001` 熔断）、纯本地脱敏权限变更流水（`page.audit.v1.<mode>.<accountId>`）及 `reattachPersistedQueues()`。
  - [extension/features/page-management.mjs](../../../extension/features/page-management.mjs)：新建主页管理 UI，保留 `.wb-empty-state` 与「默认保持留白与零自动请求」、提供右上角 3 范围更新浮层、表内搜索与双 ID 分列、三步引导「批量授权」抽屉及「管理员列表」「权限变更记录」预留挂载点，导出 `hydrateOpsQueues(props)` 与 `fixtureHandlers`。
  - [extension/features/registry.json](../../../extension/features/registry.json)：注册 `id: 'page'` 功能入口。
  - [tests/page-workbench.test.mjs](../../../tests/page-workbench.test.mjs)：新增 10 组单元测试覆盖全部验收标准。
  - 未修改 `extension/config/fixture.json`、`extension/meta-session-transport.mjs` 与 `qa/*`。
- **门禁命令**：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
  - 静态门禁扫描：`[PASS]`（`doc_id` 零硬编码 `findings: 0`、契约漂移 `findings: 0`、脱敏泄漏 `findings: 0`）
  - 全量单元测试：`[PASS]`（`tests 396`, `pass 396`, `fail 0`）
  - 退出码：`0`
