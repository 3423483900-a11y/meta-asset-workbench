# 10 BM 管理工作台：按需更新、接入 BM 与增加授权

Status: ready-for-agent
Blocked by: 09

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（User Stories 8–10、`4.1 BM 接入`、`4.2 BM 增加授权`、`4.7 分级防风控串行节奏与单批上限`）
- 视觉与规范：[CODING_STANDARDS.md](../../../CODING_STANDARDS.md) · [领域文档](../../../docs/agents/domain.md)
- 上游模块：[09-bm-transport-and-v2-batch-queue.md](09-bm-transport-and-v2-batch-queue.md) · [pixel-workbench.mjs](../../../extension/features/pixel-workbench.mjs) · [pixel-management.mjs](../../../extension/features/pixel-management.mjs)

> **兼容性红线**：**严禁修改 `extension/config/fixture.json`**（保持 `identities.A/B.businesses` 数量为 `1`，避免影响 `qa/chrome-smoke.mjs` 既有断言）。BM 管理扩展夹具全部收敛于新建的 `extension/features/bm-management.contracts.json` 与 `extension/features/bm-fixtures.mjs`。

## 实施范围

### 1. BM 管理测试契约与脱敏夹具（`extension/features/bm-management.contracts.json`、`extension/features/bm-fixtures.mjs`）

- 声明 `bm-management` 所需全部 `fixture` 读写测试契约（`listBusinesses`、`listBmPeopleAndInvites`、`listBmAdAccounts`、`readBmInvitation`、`acceptBmInvitation`、`inviteBmMember`、`removeBmMember`、`cancelBmInvite`、`removeBmAdAccount`）；
- 构造脱敏 BM 样本与场景夹具：覆盖多 BM 列表、邀请链接有效/已是成员/过期失效/受邀身份不匹配、已有同权限成员与待处理邀请防重、当前账号三重识别字段、`owned` vs `client` 广告账户、以及 `2136001` / 限流 / 切号 / 结果待核验恢复路径。

### 2. BM 管理域模型（`extension/features/bm-workbench.mjs`）

- **默认留白与按需更新**：
  - 初次进入不自动拉取列表；点击右上角「更新」浮层支持 `所有 BM` 与 `按 BM ID 过滤`（支持换行/逗号分隔数字 ID），拉取后支持按 BM 名称/ID 实时搜索，并同步回传 `loadedCounts.businesses` 供仪表盘脱敏诊断汇总；
- **`parseBmInvitationLinks(text)`**：
  - 严格白名单校验：仅允许 `https://business.facebook.com/invitation/` 且含唯一非空 `token` query 参数；
  - 单次最多导入 `100` 条；按 `token` 自动去重合并；原样保留并透传 `chosen_account_type`、`invite_join_id`、`biz_login_source`、`join_id`；
  - 队列展示标题与原因必须脱敏（例如仅展示脱敏序号/链接摘要，严禁将完整 `token` 暴露在 `ops-drawer` 标题或诊断字段中）；
- **`接入 BM`（`bm_connect`，`adapterForAccount()` 作用域）**：
  - 确认后送入 `bm_connect` 串行队列；每项先只读调用 `readBmInvitation` 核验受邀身份与当前 `c_user` 一致（不一致立即失败阻断），再调用 `acceptBmInvitation`；
  - 回执明确区分「已加入」「已是成员」「过期/失效/已接受」与 `RESULT_UNKNOWN`，接受后通过人员表或 BM 列表回查确认「已加入」；
- **`增加授权`（`bm_invite`，按目标 BM 独立建批 `adapterForBm(bmId)`）**：
  - 支持勾选 1 个或多个 BM；默认角色 `基本权限 (EMPLOYEE)`，可切换 `完全访问权限 (ADMIN)`；严格不捆绑任何资产授权；
  - 邮箱列表标准化去重与格式校验，单批上限 **`≤ 15` 项**、串行间隔 **`5–12 秒`**；
  - 写前防重预检完整拉取 `listBmPeopleAndInvites`（若 `complete !== true` 则 fail-closed 阻断不盲发），自动跳过已是同权限成员或已有待处理邀请的邮箱；发信后仅记为「已邀请，待接受」并回查确认；
- **`reattachPersistedQueues()`**：启动核验后自动检测并回挂 `bm_connect` 与 `bm_invite` 持久化批次至 `props.opsQueue`（无持久化记录时零额外请求）。

### 3. BM 管理 UI 与功能注册（`extension/features/bm-management.mjs`、`extension/features/registry.json`）

- 遵循定稿 A 纯黑白暗黑视觉规范（复用 `shell.css` / `flows.css`）；
- **默认留白兼容性**：初次进入留白容器必须保留 `.wb-empty-state` 与文案「默认保持留白与零自动请求」（保持 `qa/chrome-smoke.mjs` 既有留白断言通过）；
- 提供右上角 `更新` 筛选浮层、表内搜索框、BM 多选表格与 `接入 BM`、`增加授权` 抽屉；预留 `删除授权` 按钮挂载点（供任务 `11` 接管；Wave 4 范围的 `增加资产 → 增加主页` 不在 Wave 2 提前渲染未实现写按钮）；
- 在 `extension/features/registry.json` 注册 `id: 'bm'`，并导出 `hydrateOpsQueues(props)` 供 `workbench.mjs` 启动后回挂持久化队列。

### 4. 新增单元测试 `tests/bm-workbench.test.mjs`

- 验证进入「BM 管理」默认留白零自动请求；
- 验证「更新」2 种范围过滤与搜索、回传 `loadedCounts.businesses`；
- 验证 `parseBmInvitationLinks` 域名/参数白名单校验、100 条上限、`token` 去重与 4 项参数透传，以及受邀身份不匹配阻断与接受后回查；
- 验证 `增加授权` 默认 `EMPLOYEE`、切换 `ADMIN`、`> 15` 项单批拦截、`5–12s` 间隔、防重跳过（同权限成员与待处理邀请）、`complete: false` fail-closed、以及跨 BM 独立批次作用域与重开回挂。

## 验收标准与门禁命令

- 执行 `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`，退出码为 `0`（静态门禁 3 项全 PASS 且 `findings: 0`，全部既有与新增单元测试 100% 通过）。
- 交付时将变更文件清单与单测门禁输出追加至本票 `## Comments`。

## Comments

- **实施交付清单**：
  - `extension/features/bm-management.contracts.json`（新建）：声明 `bm-management` 全部 9 项 `fixture` 读写测试契约（`listBusinesses`、`listBmPeopleAndInvites`、`listBmAdAccounts`、`readBmInvitation`、`acceptBmInvitation`、`inviteBmMember`、`removeBmMember`、`cancelBmInvite`、`removeBmAdAccount`）。
  - `extension/features/bm-fixtures.mjs`（新建）：提供脱敏 BM 列表、邀请链接（有效/已是成员/过期失效/受邀身份不匹配/结果待核验/2136001/限流/切号）、成员与待处理邀请防重、当前账号三重标识字段及 `owned`/`client` 广告账户夹具。
  - `extension/features/bm-workbench.mjs`（新建）：实现默认留白与按需更新（`所有 BM`/`按 BM ID 过滤`、`loadedCounts.businesses` 回传）、`parseBmInvitationLinks`（白名单校验、100 条上限、`token` 去重、4 项参数透传与摘要脱敏）、`bm_connect`（`adapterForAccount()` 作用域 + 受邀身份核验 + 写后回查）、`bm_invite`（按目标 BM `adapterForBm(bmId)` 独立建批、默认 `EMPLOYEE`/切换 `ADMIN`、不捆绑资产授权、`≤ 15` 项与 `5–12s` 间隔、`complete !== true` fail-closed 阻断、同权限与待处理邀请防重跳过）及 `reattachPersistedQueues()`。
  - `extension/features/bm-management.mjs`（新建）与 `extension/features/registry.json`（更新注册 `id: 'bm'`）：提供默认留白（保留 `.wb-empty-state` 与「默认保持留白与零自动请求」）、右上角 `更新` 浮层、实时搜索、BM 多选表格、`接入 BM` / `增加授权` 抽屉、预留 `删除授权` 单 BM 按钮入口及 `hydrateOpsQueues(props)` 启动自动回挂。
  - `tests/bm-workbench.test.mjs`（新建）：覆盖默认留白零请求、更新过滤与搜索、链接白名单与脱敏、`bm_connect`、`bm_invite`、防重/fail-closed/跨 BM 独立建批、`hydrateOpsQueues` 回挂及 `registry.json` + `createEnvironment` 集成与 `fixture.json` 红线校验。
- **门禁验收输出**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`）：
  - 静态门禁扫描：`[PASS] doc_id 零硬编码扫描 (findings: 0)`、`[PASS] 契约漂移扫描 (findings: 0)`、`[PASS] 脱敏泄漏扫描 (findings: 0)`
  - 全量单元测试：`tests 372 | pass 372 | fail 0 | cancelled 0 | skipped 0`
  - 门禁汇总：`PASS | exit=0 | 失败项：0`（`总耗时：1508 ms`）
