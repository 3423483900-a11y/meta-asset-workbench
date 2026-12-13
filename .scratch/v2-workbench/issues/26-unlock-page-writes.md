# 26 解锁公共主页个人批量授权 5 项写/解析契约与非空邀请 SSR 主键

Status: ready-for-agent
Blocked by: 25

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（用户故事 13–15、§4.4、§4.7）
- 现网抓包契约：[Page 5 写契约与非空邀请 SSR 实测](../../page-management/page-writes-contract.md)（`127.0.0.1:9222` 实测 `2136001` 挑战 + `127.0.0.1:9223` 完整跑通 5 项操作 + Step 5 非空 SSR + Step 6 撤销与清零回查，5 类静态门禁 `findings: 0`）
- 领域与架构决策：[ADR-0007](../../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) · [ADR-0008](../../../docs/adr/0008-local-password-envelope-and-controlled-remember-exception.md) · [编码规范](../../../CODING_STANDARDS.md) · [V2 架构索引](../../../docs/HANDOFF-V2-ARCHITECTURE.md)

## 实施范围

### 1. 双向同步 `extension/contract-adapter.mjs` 与 `extension/config/session-contracts.json`

- 在 `extension/contract-adapter.mjs`：
  - `sessionOperations` 补入 `'resolvePageTargetUser'`、`'switchPageProfile'`、`'reauthPagePassword'`、`'invitePagePersonalAdmin'`、`'cancelPageAdminInvite'`（保留 `removePagePersonalAdmin` 仍为未验活 fail-closed `CONTRACT_UNCONFIGURED`）；
  - `supportedSession()` 补充 5 项严格契约校验：
    - `resolvePageTargetUser`：`strategy === 'graphql'`、`path.length === 0`、`validGraphqlRef(contract.graphql)`；
    - `switchPageProfile`：`strategy === 'graphql'`、`path.length === 0`、`validGraphqlRef(contract.graphql)`；
    - `reauthPagePassword`：`strategy === 'graphql'`、`path.length === 0`、`validGraphqlRef(contract.graphql)`、`validGraphqlRef(contract.graphqlQueries?.reauthStep)`；
    - `invitePagePersonalAdmin`：`strategy === 'graphql'`、`path.length === 0`、`validGraphqlRef(contract.graphql)`、`contract.constants?.grantFullControl === true`、`Number.isInteger(contract.constants?.scale) && contract.constants.scale > 0`；
    - `cancelPageAdminInvite`：`strategy === 'graphql'`、`path.length === 0`、`validGraphqlRef(contract.graphql)`、`Number.isInteger(contract.constants?.scale) && contract.constants.scale > 0`。
- 在 `extension/config/session-contracts.json`（全部 `channel: "browser-session"`、`apiVersion: "v18.0"`、`strategy: "graphql"`、`path: []`，零硬编码 `doc_id` 至 `.mjs`）：
  - `reads.resolvePageTargetUser`：`method: "GET"`、`graphql: { friendlyName: "useProfilePlusAddPermissionsSearchDataSourceQuery", docId: "9673725249401044" }`；
  - `writes.switchPageProfile`：`method: "POST"`、`graphql: { friendlyName: "CometProfileSwitchMutation", docId: "29569331136046912" }`；
  - `writes.reauthPagePassword`：`method: "POST"`、`graphql: { friendlyName: "ProfilePlusMarkReauthedMutation", docId: "24066063156313418" }`、`graphqlQueries: { reauthStep: { friendlyName: "ProfilePlusReauthPasswordStepQuery", docId: "23900760922861576" } }`；
  - `writes.invitePagePersonalAdmin`：`method: "POST"`、`graphql: { friendlyName: "ProfilePlusCoreAppAdminInviteMutation", docId: "28337766255905652" }`、`constants: { grantFullControl: true, scale: 2 }`；
  - `writes.cancelPageAdminInvite`：`method: "POST"`、`graphql: { friendlyName: "ProfilePlusCancelAdminInviteMutation", docId: "29139951252361418" }`、`constants: { scale: 2 }`；
  - **安全红线**：严禁登记或调用 `TwoStepVerificationRootQuery`（`26677319665197312`）；`removePagePersonalAdmin` 保持不登记（fail-closed `CONTRACT_UNCONFIGURED`）。

### 2. 升级 `extension/session-provider.mjs`（最小只读扩展）

- 新增只读方法 `getActiveProfileId()`：读取 `COOKIE_URL` 的 `i_user` Cookie；仅当为纯数字且与当前 `c_user`（`accountId`）不同时返回该数字字符串，否则返回 `null`（不修改 `sessionRevision`、不缓存持久化、单测桩返回与 `c_user` 同值时安全返回 `null`）。

### 3. 升级 `extension/transports/page-session-transport.mjs`

- **Actor 身份与反 CSRF 同步**：
  - 新增单调递增 `let mutationSeq = 0` 生成 Relay `client_mutation_id: String(++mutationSeq)`；
  - 维护与 `(accountId, revision)` 绑定的进程内存状态 `activeProfileState`（`{ accountId, revision, profileId }`）与 `dtsgNeedsRefresh` 标志（账号或 `revision` 变化时自动清空）；
  - `callWwwGraphql` 支持 `user` 与 `forceRefreshDtsg` 参数：`const actorAv = isNumericId(av) ? av : gate.accountId; const actorUser = isNumericId(user) ? user : actorAv;`，同时写入 `av = actorAv` 与 `__user = actorUser`（修复原先 `__user` 恒为个人 `gate.accountId` 导致切主页后 `__user !== av` 的实网缺陷）；当 `dtsgNeedsRefresh` 为真时调用 `sessionProvider.getDtsgTokens({ signal, forceRefresh: true })` 并在成功后清零标志；
  - `readMetaJsonResponse` 同步兼容数字类型 `body.error`（`typeof err === 'number' ? { code: err } : ...`）。
- **修复 SSR 名册与非空邀请解析**：
  - `normalizeAdminNode`：过滤掉 `__typename === 'ProfileCoreAppAdminInvite' || __isProfileAdminInvite === 'ProfileCoreAppAdminInvite' || __typename === 'ProfileLimitedAccessRoleAdminInvite'` 节点，严禁将 `core_app_direct_admins_and_invites` 中的待接受邀请误混入已确认 `admins`（避免 UI 误列且避免写后回查误判为「已确认成为管理员」）；
  - `normalizeOutgoingInvite`：优先按实测结构读取 `inviteId = cleanString(node.profile_admin_invite_id) || cleanString(node.id) || cleanString(node.invite_id) || null`（严禁回退 `admin_or_invitee_id` 或 `admin_profile.id`），并优先从 `node.admin_profile`（其次 `node.invitee` / `node.user`）提取 `inviteeId` 与 `inviteeName`，同时补充 `adminType` 与 `daysUntilExpiration`。
- **升级 5 项处理器真机路径**（保留对既有合成单测兼容，但真机 `friendlyName` / 实网响应根键一律严格 fail-closed）：
  - `handleSwitchPageProfile`：发送精确 1 键 `variables: { profile_id: profileId }`（移除冗余 `page_id`）；切换前发起方 `av`/`__user` 取 `await resolveCurrentActorId(gate.accountId, bound.revision)`（优先 `sessionProvider.getActiveProfileId?.()`，其次 `activeProfileState.profileId`，回退 `gate.accountId`）；真机（`friendlyName === 'CometProfileSwitchMutation'` 或响应含 `profile_switcher_comet_login`）严格校验 `cleanString(res.data?.data?.profile_switcher_comet_login?.id) === profileId`，成功后更新 `activeProfileState` 并置 `dtsgNeedsRefresh = true`，否则 fail-closed 返回 `RESULT_UNKNOWN`；
  - `handleResolvePageTargetUser`：`strategy === 'graphql'` 发送 `variables: { search_term: rawTarget }`，`av` 取 `isNumericId(input?.profileId) ? input.profileId : undefined`；真机（`friendlyName === 'useProfilePlusAddPermissionsSearchDataSourceQuery'` 或存在 `data.profile_plus_user_search` 数组）严格解析 `profile_plus_user_search[]`：若入参带明确数字 UID（`input.uid` 或纯数字 `rawTarget`）则严格按 `item.user_id === expectedUid` 精确匹配，未命中返 `READ_FAILED`；否则按 `user_id` 去重后仅在唯一命中（`length === 1`）时返回 `{ userId, name }`，0 条或多条多义均 fail-closed 返回 `READ_FAILED`；
  - `handleReauthPagePassword`：真机要求 `isNumericId(profileId)`（缺失返 `INVALID_INPUT`）；若配置了 `contract.graphqlQueries?.reauthStep`，先以 `av = __user = profileId` 调用 `ProfilePlusReauthPasswordStepQuery`（`variables: {}`），失败立即阻断且不触发密码加密或提交；随后本地加密密码（生成 `#PWD_BROWSER:5` 密码信封），以 `av = __user = profileId` 发送 `variables: { input: { password: { sensitive_string_value: encrypted.data.envelope }, actor_id: profileId, client_mutation_id: String(++mutationSeq) } }`；真机严格校验 `res.data?.data?.admin_management_mark_reauthed?.reauth_is_successful`（`true` 成功、`false` 返 `REAUTH_FAILED`、缺失返 `RESULT_UNKNOWN`），全链路零密码/零信封泄露；
  - `handleInvitePagePersonalAdmin`：仅允许默认全部管理权限（`grantFullControl !== false`，且若传入 `input.permissions` 数组则必须为 `['FULL_CONTROL']`），非完全控制入参一律 fail-closed 拦截；以 `av = __user = profileId` 发送 `variables: { input: { additional_profile_id: profileId, admin_id: targetUserId, grant_full_control: true, actor_id: profileId, client_mutation_id: String(++mutationSeq) }, scale: contract?.constants?.scale ?? 2 }`；真机严格校验 `res.data?.data?.profile_plus_core_admin_invite?.is_invite_sent`（`true` 成功并顺带从回执 `profile_with_biz_tools.outgoing_core_app_admin_invites` 中按 `admin_profile.id === targetUserId` 提取可选 `inviteId`、`false` 返 `ITEM_FAILED`、缺失/`null` 返 `RESULT_UNKNOWN`）；遇到 `code: 2136001` 经 `readMetaJsonResponse` / `classifyMetaError` 触发 `onAuthFailure()` 与 `SECURITY_CHALLENGE`（严禁透出 `description` 中的 `encrypted_context` / `account_id`）；
  - `handleCancelPageAdminInvite`：真机要求 `isNumericId(profileId)`；以 `av = __user = profileId` 发送 `variables: { input: { profile_admin_invite_id: inviteId, profile_with_biz_tools_id: profileId, actor_id: profileId, client_mutation_id: String(++mutationSeq) }, scale: contract?.constants?.scale ?? 2 }`；真机（`friendlyName === 'ProfilePlusCancelAdminInviteMutation'` 或存在 `cancel_profile_plus_admin_invite`）严格校验 `cancelObj.id === profileId`、`Array.isArray(cancelObj.outgoing_core_app_admin_invites)`（且若存在 `outgoing_limited_access_role_admin_invites` 须为数组）且目标 `inviteId` 已不在上述两数组任一元素的 `profile_admin_invite_id` / `id` 中，方判 `{ ok: true, data: { inviteId, profileId, cancelled: true } }`，否则 fail-closed 返回 `RESULT_UNKNOWN`。

### 4. 同步 `extension/features/page-workbench.mjs`

- `normalizeRosterPendingInvite`：支持从 `raw.inviteId` / `raw.profile_admin_invite_id` / `raw.id` 提取规范 `inviteId`（严禁回退 `inviteeId` 或 `admin_or_invitee_id`），并支持从 `raw.admin_profile?.id` / `raw.admin_profile?.name` 提取受邀人信息；缺失标识时的 `cannotCancelReason` 更新为清晰说明（禁止以受邀人 UID 替代撤销）；
- `reviewPageBulkAuth`：调用 `resolvePageTargetUser` 时透传 `profileId: selectedPages[0]?.profileId || undefined`；
- `cancelPendingPageInvite`：支持读取 `invite.inviteId` / `invite.profile_admin_invite_id` / `invite.id`（缺失或仅有 `inviteeId` / `admin_or_invitee_id` 一律 `INVITE_NOT_CANCELLABLE` 拦截）；在 `scope.context.mode === 'live'` 且存在有效 `resolved.profileId` 且 `scope.adapter.availability('switchPageProfile').ok` 时，先调用 `switchPageProfile({ profileId: resolved.profileId, pageInternalId: resolved.pageInternalId })`（同步重置 `activeReauthedPageKey = null`）确保处于正确主页身份，切身失败或未确认 `switched === true` 时中止且不发撤销请求。

### 5. 更新交接文档 `docs/HANDOFF-V2-ARCHITECTURE.md`

- 更新 §1.4 已验活契约计数为 **20 项读操作 + 14 项写操作**（新增 `resolvePageTargetUser`、`switchPageProfile`、`reauthPagePassword`、`invitePagePersonalAdmin`、`cancelPageAdminInvite`）；明确 12 项 BM 操作与 7 项工作台现用 Page 操作均已解锁，仅余 UI 未暴露的可选操作 `removePagePersonalAdmin` 保持 `CONTRACT_UNCONFIGURED`；底部测试清单补入 `page-live-unlock-contracts`。

### 6. 同步既有单测并新增 `tests/page-live-unlock-contracts.test.mjs`

- 同步 `tests/bm-transport-and-queue.test.mjs`（未配置探针由 `invitePagePersonalAdmin` 改为 `removePagePersonalAdmin`）；
- 同步 `tests/page-transport-and-crypto.test.mjs`（校验 7 项已验活 + 仅 `removePagePersonalAdmin` 未配置；密码重验测试更新为校验 `vars.input.password?.sensitive_string_value`）；
- 同步 `tests/page-roster-and-audit.test.mjs`（验证缺失 `inviteId`/`profile_admin_invite_id`/`id` 仅含 `inviteeId`/`admin_or_invitee_id` 时仍 fail-closed 拦截，且合法 `profile_admin_invite_id` 可正常撤销）；
- 新增 `tests/page-live-unlock-contracts.test.mjs`：完整覆盖 8 组场景：
  1. 双向契约校验与 `26677319665197312` 零登记、`removePagePersonalAdmin` 仍为 `CONTRACT_UNCONFIGURED`；
  2. `switchPageProfile` 多主页连续切换 `av`/`__user`、`getActiveProfileId()`（`i_user`）与 `forceRefresh` 刷新 `fb_dtsg`/`lsd`；
  3. `resolvePageTargetUser` 精确 UID 匹配、唯一姓名命中与 0/多条多义拦截；
  4. `reauthPagePassword` 前置步查询 `ProfilePlusReauthPasswordStepQuery`、`password.sensitive_string_value` 对象、全链路零密码/信封泄露；
  5. `invitePagePersonalAdmin` `grant_full_control: true`、`2136001` 安全挑战熔断且零透出 `encrypted_context`/`account_id`、非完全控制入参 fail-closed 拦截；
  6. `readPageAdminPermissions` 非空 `outgoing_core_app_admin_invites` 解析（`profile_admin_invite_id` 与 `admin_profile`）及从 `admins` 中剔除 `ProfileCoreAppAdminInvite`；
  7. `cancelPageAdminInvite` 单/多邀请残余校验与缺字段 `RESULT_UNKNOWN`；
  8. `page-workbench` 真机模式端到端授权回查与撤销闭环（含 `live` 模式先切换主页身份）。

## 兼容性与安全红线

- 严禁修改 `extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs`；
- `extension/**/*.mjs` 零硬编码 `doc_id`；
- 严禁登记或调用 `TwoStepVerificationRootQuery`（`26677319665197312`）；
- 严禁修改 `qa/chrome-page.mjs` 与 UI 布局。

## 验收标准与门禁命令

- 本票不改 UI 布局与 Chrome QA 夹具流程，按快速迭代纪律执行轻量门禁（标准沙盒即可）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`：5 类静态门禁 `findings: 0`、全量单元测试 `fail 0` / `skip 0` / `cancelled 0`。
- 交付时将变更清单与实测摘要追加至本票末尾的评论章节，并以结构化 Markdown 输出交付报告。

## Comments

### 2026-12-02 实施与门禁验收摘要

- **变更文件清单**：
  - `extension/contract-adapter.mjs`、`extension/config/session-contracts.json`（登记 `resolvePageTargetUser`、`switchPageProfile`、`reauthPagePassword`、`invitePagePersonalAdmin`、`cancelPageAdminInvite`，合计 20 项读 + 14 项写；`removePagePersonalAdmin` 保持未登记 fail-closed `CONTRACT_UNCONFIGURED`）
  - `extension/session-provider.mjs`（新增只读 `getActiveProfileId()` 读取 `i_user`）
  - `extension/transports/page-session-transport.mjs`（同步 `av`/`__user` 与 `forceRefresh` 反 CSRF、`readMetaJsonResponse` 数字 `body.error`、过滤 `normalizeAdminNode` 邀请节点、升级 `normalizeOutgoingInvite` 与 5 项真机处理器路径）
  - `extension/features/page-workbench.mjs`（兼容 `profile_admin_invite_id`/`admin_profile`、`reviewPageBulkAuth` 透传 `profileId`、`cancelPendingPageInvite` 在 `live` 模式先执行 `switchPageProfile`）
  - `docs/HANDOFF-V2-ARCHITECTURE.md`（更新 §1.4 契约计数与底部测试清单）
  - `tests/bm-transport-and-queue.test.mjs`、`tests/page-transport-and-crypto.test.mjs`、`tests/page-roster-and-audit.test.mjs`、新增 `tests/page-live-unlock-contracts.test.mjs`（覆盖 8 组场景）
- **红线核对**：
  - 未修改 `extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs`、`qa/chrome-page.mjs` 及任何 UI 布局；
  - `extension/**/*.mjs` 零硬编码 `doc_id`；
  - 零登记/调用 `TwoStepVerificationRootQuery`（`26677319665197312`）；
  - 全链路零明文密码、`#PWD_BROWSER:5` 信封、`encrypted_context` 或真实数字 ID 泄露。
- **门禁实测**：`node scripts/check.mjs --unit-only` 退出码 `0`（5 类静态门禁 `findings: 0`，全量单元测试 `440` 项 `pass 440` / `fail 0` / `skip 0` / `cancelled 0`）。
