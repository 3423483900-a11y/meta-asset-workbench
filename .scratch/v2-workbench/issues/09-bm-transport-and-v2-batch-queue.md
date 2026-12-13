# 09 BM 传输基座与 V2 串行队列底座升级

Status: ready-for-agent
Blocked by: 05, 06, 07, 08

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（User Stories 8–10, 13–15, 26、`BatchScope`、`4.7 分级防风控串行节奏与单批上限`）
- 现网实测与规范：[BM 人员与邀请列表契约](../../bm-management/contracts.md) · [公共主页访问权限契约](../../page-management/contracts.md) · [CODING_STANDARDS.md](../../../CODING_STANDARDS.md) · [现网抓包手册](../../../docs/agents/live-capture-playbook.md) · [领域文档](../../../docs/agents/domain.md)
- 复用底座：[session-base.mjs](../../../extension/transports/session-base.mjs) · [contract-adapter.mjs](../../../extension/contract-adapter.mjs) · [batch-queue.mjs](../../../extension/batch-queue.mjs) · [ops-drawer.mjs](../../../extension/ui/ops-drawer.mjs) · [session.mjs](../../../extension/session.mjs)

> **架构红线**：**严禁向 `extension/meta-session-transport.mjs` 追加任何 V2 BM 业务代码**。所有新增 BM 传输处理器必须落在新建模块 `extension/transports/bm-session-transport.mjs` 中，并通过 `extension/environment.mjs` 轻量组合。

## 实施范围

### 1. 契约适配器与外置契约配置（`extension/contract-adapter.mjs`、`extension/config/session-contracts.json`）

- **退役黑名单更新**：在 `extension/contract-adapter.mjs` 的 `RETIRED_DOC_IDS` 中追加：
  - `26929347616691112`（DSH-2 实测退役的 `BizKitSettingsPeopleTableListPaginationQuery`）；
  - `7549643858456643`（DSH-3 实测退役的 `CometProfilePlusAdminPermissionsRootQuery`）。
- **新增 `'ssr-preload'` 策略校验**：在 `supportedSession` 增加 `strategy: 'ssr-preload'` 支持（允许路径如 `['latest', 'settings', 'business_users']` 且不要求 `docId`），100% 保持 V1 全部校验不变。
- **双向对称登记 3 项已验活 BM 只读契约**（同步更新 `sessionOperations` 与 `session-contracts.json` 的 `reads`）：
  1. `listBusinesses`：`GET`，`strategy: 'graph'`，`path: ['me', 'businesses']`，`EAAI` + fallback `EAAB`/`EAAG`；
  2. `listBmPeopleAndInvites`：`GET`，`strategy: 'ssr-preload'`，`path: ['latest', 'settings', 'business_users']`；
  3. `listBmAdAccounts`：`GET`，`strategy: 'graph'`，`path: ['{bmId}']`，`EAAI` + fallback `EAAB`/`EAAG`（保留 `owned` / `client` 归属分类，不破坏 V1 `listAdAccounts` 语义）。
- **新增 BM 写/辅助读操作白名单与合规门禁**：
  - 按需在 `BM_SESSION_OPERATIONS` 与传输层支持契约驱动的 `readBmInvitation`、`acceptBmInvitation`、`inviteBmMember`、`removeBmMember`、`cancelBmInvite`、`removeBmAdAccount`；
  - **严格遵守 `CODING_STANDARDS.md` §4.1 & `live-capture-playbook.md` §1**：任何未完成最小现网 HAR 验活的历史写 `doc_id`（例如 `6857625997606127`、`7500938329918016`）**严禁写入 `extension/config/session-contracts.json`**，使真实模式未验活写操作默认 fail-closed 返回 `CONTRACT_UNCONFIGURED`。

### 2. 新建 BM 域会话传输模块（`extension/transports/bm-session-transport.mjs`、`extension/environment.mjs`、`extension/manifest.json`）

- 基于 `extension/transports/session-base.mjs` 实现 `createBmSessionTransport({ sessionProvider, fetchImpl })`，所有处理器严禁裸 `throw`，一律通过 `normalizeTransportFailure` 归一化标准 `Failure` 并接入 `2136001` / `challenge_type === 'reauth'` → `SECURITY_CHALLENGE` 与白名单诊断：
  - **`listBusinesses`**：复用 `normalizePageInfo` 完整游标分页与异常分页 fail-closed 拦截，支持可选 `bmIds` 过滤；
  - **`listBmPeopleAndInvites`**：请求 `https://business.facebook.com/latest/settings/business_users?business_id={bmId}` 文档 HTML，解析 DSH-2 实测 Relay SSR preload 路径 `result.data.business.business_users_and_invitations.{edges, page_info}`：
    - 区分 `BusinessUser`（正式成员）与 `BusinessRoleRequest`（待处理邀请，`roleColumn.role_request_status === 'PENDING'`）；
    - 提取 `id`、`businessUserID`、`name`、`nameColumn.invited_email` / `pending_email` / `actionsColumn.email`、`roleColumn` 摘要与业务级 `permitted_business_account_tasks`（严禁与主页 `PROFILE_PLUS_*` 混用）、`statusColumn.can_viewer_remove_result`、`statusColumn.is_last_mv4b_key_admin`、`actionsColumn.is_invitation_cancellable`；
    - 严格分页门禁：仅当 `page_info.has_next_page === false` 时标记 `complete: true`；若 `has_next_page === true` 或 `page_info` 缺失/畸形，必须显式返回 `complete: false`（fail-closed）；
  - **`listBmAdAccounts`**：解析 `owned_ad_accounts` 与 `client_ad_accounts`，为每条广告账户显式标记 `ownership: 'owned' | 'client'`，异常分页一律 fail-closed；
  - **契约驱动写处理器（零硬编码 `doc_id`）**：实现 `readBmInvitation`（核验受邀身份匹配 `c_user`）、`acceptBmInvitation`（`b-graph` + EAA token 放 body + 原样透传 `token`/`chosen_account_type`/`invite_join_id`/`biz_login_source`/`join_id` + 以 `data.bizapp_accept_invitation` 判成功）、`inviteBmMember`（`POST /{bmId}/business_users` + `email` + `role` + `access_token`）、`removeBmMember`、`cancelBmInvite`、`removeBmAdAccount`。
- **`extension/environment.mjs`**：轻量路由组合 `meta-session-transport.mjs` 与 `bm-session-transport.mjs`，保持 V1 通道隔离与 `CONFIG_UNAVAILABLE` fail-closed 语义不变。
- **`extension/manifest.json`**：在 `host_permissions` 中补充 `https://b-graph.facebook.com/*`（**不改动 `extension/net-rules.mjs` 4 条 DNR 规则**，保持 `qa/chrome-smoke.mjs` 断言 `installedRules.length === 4` 兼容）。

### 3. 升级串行队列、右侧操作记录与账号级会话作用域（`batch-queue.mjs`、`ops-drawer.mjs`、`session.mjs`）

- **`extension/batch-queue.mjs`**：
  - 100% 保持 V1 `share` / `assign` 校验、持久化与行为不变；
  - 扩展支持 V2 `kind`（`bm_connect`、`bm_invite`、`bm_remove_member`、`bm_remove_ad_account`、`bm_add_page`、`page_auth`），允许 `context.bmId` 匹配 `/^(?:\d+|ACCOUNT|PERSONAL)$/`；
  - 支持 V2 条目标识 `itemKey` 去重与跨批次重叠防重（保留 `pixelId`/`targetId` 用于 V1）；
  - 内置分级防风控默认间隔与单批上限（支持传入 `delayRange` / `maxItems` 覆写）：
    - 高敏写（`bm_invite`、`bm_remove_member`、`page_auth`）：默认 `5000–12000 ms` 随机间隔，单批上限 `maxItems: 15`；
    - 接入 BM（`bm_connect`）：默认 `2000–5000 ms` 随机间隔，单批上限 `maxItems: 100`；
    - 移除共享广告账户（`bm_remove_ad_account`）：默认 `2000–5000 ms` 随机间隔，单批上限 `maxItems: 50`。
- **`extension/ui/ops-drawer.mjs`**：兼容渲染 V2 条目标题（`row.title || row.itemLabel || row.itemKey`，禁止出现 `undefined → undefined`），当 `entry.bmId === 'ACCOUNT'` 时作用域标签展示 `账号级作用域`；更新空态提示文案以体现分级防风控间隔。
- **`extension/session.mjs`**：新增 `contextForAccount()` 与 `adapterForAccount()`（作用域 `mode + accountId + ACCOUNT`，具备独立平台暂停门禁与账号切换校验，不影响 V1 `session.adapter` 与 `adapterForBm`）。

### 4. 新增单元测试 `tests/bm-transport-and-queue.test.mjs`

- 校验 `RETIRED_DOC_IDS` 拦截 `26929347616691112` 与 `7549643858456643`；
- 校验 `createBmSessionTransport` 3 项只读操作（含 DSH-2 SSR preload 解析、`has_next_page: true` fail-closed、`owned`/`client` 区分）；
- 校验契约驱动写处理器注入合成契约后的正确执行、异常零裸 `throw`、`2136001` 熔断映射 `SECURITY_CHALLENGE`、以及脱敏诊断零泄露；
- 校验 V2 `batch-queue` 分级 `5–12s` 间隔、`≤ 15` / `≤ 100` 单批上限、`ACCOUNT` 作用域隔离、`ops-drawer` V2 行渲染。

## 验收标准与门禁命令

- 执行 `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`，退出码为 `0`（静态门禁 3 项全 PASS 且 `findings: 0`，全部既有与新增单元测试 100% 通过）。
- 交付时将变更文件清单与单测门禁输出追加至本票 `## Comments

- **实施交付清单**：
  - `extension/contract-adapter.mjs`：在 `RETIRED_DOC_IDS` 追加 `26929347616691112`、`7549643858456643` 并导出 `RETIRED_DOC_IDS` 与 `BM_SESSION_OPERATIONS`；在 `sessionOperations` 登记 3 项已验活 BM 只读操作（`listBusinesses`、`listBmPeopleAndInvites`、`listBmAdAccounts`）；在 `supportedSession` 增加 `'ssr-preload'` 与 `'b-graph'` 策略校验。
  - `extension/config/session-contracts.json`：仅在 `reads` 登记 3 项已验活 BM 只读契约（`listBusinesses`、`listBmPeopleAndInvites`、`listBmAdAccounts`），未验活 BM 写操作保持未登记以实现默认 `CONTRACT_UNCONFIGURED` fail-closed。
  - `extension/transports/bm-session-transport.mjs`（新建）：基于 `session-base.mjs` 实现 `createBmSessionTransport` 与 `extractBmPeoplePreload`，覆盖 3 项只读契约（含 DSH-2 Relay SSR preload 解析与 `has_next_page !== false` fail-closed、`owned`/`client` 区分）及 6 项契约驱动写/辅助读处理器（零硬编码 `doc_id`、无裸 `throw`、`2136001`/`reauth` 映射 `SECURITY_CHALLENGE`、白名单诊断零泄露）。
  - `extension/environment.mjs`：轻量路由组合 `meta-session-transport.mjs` 与 `bm-session-transport.mjs`，保持 `extension/meta-session-transport.mjs` 冻结未改动，保持 `CONFIG_UNAVAILABLE` fail-closed 与 V1 通道隔离不变。
  - `extension/manifest.json`：在 `host_permissions` 补充 `https://b-graph.facebook.com/*`（`extension/net-rules.mjs` 保持 4 条 DNR 规则未改动）。
  - `extension/batch-queue.mjs`：导出 `QUEUE_POLICIES`，保持 V1 `share` / `assign` 原有行为与持久化兼容，扩展 V2 类型、`ACCOUNT` / `PERSONAL` 作用域、`itemKey` 去重防重及分级防风控限流（`5000–12000 ms` / `maxItems: 15`、`2000–5000 ms` / `maxItems: 100`、`2000–5000 ms` / `maxItems: 50`）。
  - `extension/ui/ops-drawer.mjs`：兼容渲染 V2 行标题（`row.title || row.itemLabel || row.itemKey`）、`ACCOUNT` 作用域标签（`账号级作用域`）及分级防风控间隔空态文案。
  - `extension/session.mjs`：新增 `deriveAccountContext`、`contextForAccount()` 与 `adapterForAccount()`，提供独立 `ACCOUNT` 作用域暂停门禁与账号切换失效校验。
  - `tests/bm-transport-and-queue.test.mjs`（新建）：覆盖退役 `doc_id` 拦截、BM 只读/写契约、无裸 `throw`、`2136001` 熔断、脱敏诊断、V2 队列分级限流、`ACCOUNT` 作用域与 `ops-drawer` 渲染。
- **门禁验收输出**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`）：
  - 静态门禁扫描：`[PASS] doc_id 零硬编码扫描 (findings: 0)`、`[PASS] 契约漂移扫描 (findings: 0)`、`[PASS] 脱敏泄漏扫描 (findings: 0)`
  - 全量单元测试：`tests 365 | pass 365 | fail 0 | cancelled 0 | skipped 0`
  - 门禁汇总：`PASS | exit=0 | 失败项：0``。

## Comments

- **实施交付清单**：
  - `extension/contract-adapter.mjs`：在 `RETIRED_DOC_IDS` 追加 `26929347616691112`、`7549643858456643` 并导出 `RETIRED_DOC_IDS` 与 `BM_SESSION_OPERATIONS`；在 `sessionOperations` 登记 3 项已验活 BM 只读操作（`listBusinesses`、`listBmPeopleAndInvites`、`listBmAdAccounts`）；在 `supportedSession` 增加 `'ssr-preload'` 与 `'b-graph'` 策略校验。
  - `extension/config/session-contracts.json`：仅在 `reads` 登记 3 项已验活 BM 只读契约（`listBusinesses`、`listBmPeopleAndInvites`、`listBmAdAccounts`），未验活 BM 写操作保持未登记以实现默认 `CONTRACT_UNCONFIGURED` fail-closed。
  - `extension/transports/bm-session-transport.mjs`（新建）：基于 `session-base.mjs` 实现 `createBmSessionTransport` 与 `extractBmPeoplePreload`，覆盖 3 项只读契约（含 DSH-2 Relay SSR preload 解析与 `has_next_page !== false` fail-closed、`owned`/`client` 区分）及 6 项契约驱动写/辅助读处理器（零硬编码 `doc_id`、无裸 `throw`、`2136001`/`reauth` 映射 `SECURITY_CHALLENGE`、白名单诊断零泄露）。
  - `extension/environment.mjs`：轻量路由组合 `meta-session-transport.mjs` 与 `bm-session-transport.mjs`，保持 `extension/meta-session-transport.mjs` 冻结未改动，保持 `CONFIG_UNAVAILABLE` fail-closed 与 V1 通道隔离不变。
  - `extension/manifest.json`：在 `host_permissions` 补充 `https://b-graph.facebook.com/*`（`extension/net-rules.mjs` 保持 4 条 DNR 规则未改动）。
  - `extension/batch-queue.mjs`：导出 `QUEUE_POLICIES`，保持 V1 `share` / `assign` 原有行为与持久化兼容，扩展 V2 类型、`ACCOUNT` / `PERSONAL` 作用域、`itemKey` 去重防重及分级防风控限流（`5000–12000 ms` / `maxItems: 15`、`2000–5000 ms` / `maxItems: 100`、`2000–5000 ms` / `maxItems: 50`）。
  - `extension/ui/ops-drawer.mjs`：兼容渲染 V2 行标题（`row.title || row.itemLabel || row.itemKey`）、`ACCOUNT` 作用域标签（`账号级作用域`）及分级防风控间隔空态文案。
  - `extension/session.mjs`：新增 `deriveAccountContext`、`contextForAccount()` 与 `adapterForAccount()`，提供独立 `ACCOUNT` 作用域暂停门禁与账号切换失效校验。
  - `tests/bm-transport-and-queue.test.mjs`（新建）：覆盖退役 `doc_id` 拦截、BM 只读/写契约、无裸 `throw`、`2136001` 熔断、脱敏诊断、V2 队列分级限流、`ACCOUNT` 作用域与 `ops-drawer` 渲染。
- **门禁验收输出**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`）：
  - 静态门禁扫描：`[PASS] doc_id 零硬编码扫描 (findings: 0)`、`[PASS] 契约漂移扫描 (findings: 0)`、`[PASS] 脱敏泄漏扫描 (findings: 0)`
  - 全量单元测试：`tests 365 | pass 365 | fail 0 | cancelled 0 | skipped 0`
  - 门禁汇总：`PASS | exit=0 | 失败项：0`
