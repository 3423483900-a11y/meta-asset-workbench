# 23 解锁 BM 人员多页分页、`cancelBmInvite` 与 `inviteBmMember`（EMPLOYEE）真实契约

Status: ready-for-agent
Blocked by: 20, 21, 22

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（用户故事 10、14、§4.2、§4.7）
- 现网抓包契约：
  - [DSH-2 BM 人员与邀请列表 SSR 契约](../../bm-management/contracts.md)
  - [DSH-4B1 `cancelBmInvite` 与分页 query 实测](../../bm-management/cancel-invite-contract.md)（§1–§5）
  - [DSH-4A3 / 4A4 `inviteBmMember` 实测](../../bm-management/invite-write-contract.md)（§10–§11）
- 规范与交接：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [V2 架构索引](../../../docs/HANDOFF-V2-ARCHITECTURE.md)

## 实施范围

### 1. 双向同步 `extension/contract-adapter.mjs` 与 `extension/config/session-contracts.json`

- 在 `extension/contract-adapter.mjs` 的 `sessionOperations` 中新增 `'inviteBmMember'` 与 `'cancelBmInvite'`（二者已在 `BM_SESSION_OPERATIONS` 中）。
- 在 `extension/config/session-contracts.json` 严格双向更新以下 3 项（全部 `channel: "browser-session"`、`apiVersion: "v16.0"`，零硬编码 `doc_id`）：
  - `reads.listBmPeopleAndInvites`：保持 `strategy: "ssr-preload"` 与 `path: ["latest", "settings", "business_users"]`，新增 `graphqlQueries: { pagination: { friendlyName: "BizKitSettingsPeopleTableListPaginationQuery", docId: "28178642815148308" } }`。
  - `writes.cancelBmInvite`：登记为 `strategy: "graphql"`、`path: []`、`graphql: { friendlyName: "BizKitSettingsRemovePendingUserMutation", docId: "9598002093655175" }`。
  - `writes.inviteBmMember`：登记为 `strategy: "graphql"`、`path: []`、`graphql: { friendlyName: "BizKitSettingsInvitePeopleModalMutation", docId: "39532083969769717" }`、`constants: { inviteOriginSurface: "MBS_INVITE_USER_FLOW", roleTaskIds: { EMPLOYEE: ["926381894526285"] } }`。
    - **严禁猜测 `ADMIN` 其余 9 个 `task_id`**：`roleTaskIds.ADMIN` 暂不写入，待 `DSH-4A5` 补全 10 元素数组后再解锁。
- 在 `supportedSession()` 中补充校验：
  - `listBmPeopleAndInvites` 须含 `validGraphqlRef(contract.graphqlQueries?.pagination)`；
  - `cancelBmInvite` 须为 `graphql` + `validGraphqlRef(contract.graphql)`；
  - `inviteBmMember` 须为 `graphql` + `validGraphqlRef(contract.graphql)` + `validBmInviteConstants(contract.constants)`（`inviteOriginSurface` 非空字符串，`roleTaskIds.EMPLOYEE` 为非空纯数字字符串数组；若提供 `roleTaskIds.ADMIN` 亦须为非空纯数字字符串数组）。

### 2. 升级 `extension/transports/bm-session-transport.mjs`

- **`handleListBmPeopleAndInvites`（SSR 首屏 + 多页 GraphQL 续页）**：
  - 首屏仍拉取 SSR preload 并归一化；若 `pageInfo.has_next_page === true` 且配置了 `contract.graphqlQueries?.pagination`，则按 `CODING_STANDARDS.md` §4.2 循环调用 `callBizGraphql`，入参严格对齐 DSH-4B1 §5 实测 13 个 `variables`（`id: bmId`、`first: 10`、`cursor`、`searchTerm: ""`、`orderBy: ""`、`asset_types: null`、`businessAccessType: null`、`businessAccountTypes: null`、`businessUserStatusType: null`、`permissions: null`、`isUnifiedSettings: true`、`shouldUseNewEmptyState: false`、`__relay_internal__pv__BizKitSettingsPeopleEmptyStaterelayprovider: false`），读取 `data.node.business_users_and_invitations.{edges, page_info}` 并按 `seenCursors` 去重续页；
  - 任一续页发生全局停发（`SECURITY_CHALLENGE`、`AUTH_EXPIRED`、`LOGIN_REQUIRED`、`RATE_LIMITED`、`IDENTITY_UNVERIFIED`）立即返回失败；普通读错或游标非法/重复时保留已读行并返回 `complete: false` + 诊断事件；
  - 同步更新 `normalizeBmPersonEdge` 将 `roleRequestStatus === 'PENDING_INTEGRITY_REVIEW'` 识别为待处理邀请（`kind: 'invite'`）。
- **`handleCancelBmInvite`**：
  - `strategy === 'graphql'` 路径发送**扁平单键** `variables: { businessRoleRequestID: inviteId }`（无 `input` 包装层），并严格校验 `cleanString(res.data?.data?.business_settings_remove_pending_user?.removed_business_role_request_id) === inviteId` 才返回 `{ ok: true, data: { bmId, inviteId, cancelled: true } }`；缺失或回显 ID 不符一律 fail-closed 返回 `RESULT_UNKNOWN`（保留现有 `graph` 路径仅作单测向后兼容）。
- **`handleInviteBmMember`**：
  - `strategy === 'graphql'` 路径查 `contract.constants?.roleTaskIds?.[role]`，若当前角色未配置（如未补抓 `ADMIN`）立即零网络请求 fail-closed 返回 `CONTRACT_UNCONFIGURED`；
  - 已配置角色按 DSH-4A3/4A4 构造 12 键 `variables.input`（`actor_id: gate.accountId`、`client_mutation_id`、`business_id: bmId`、`business_emails: [email]`、`invite_origin_surface: contract.constants.inviteOriginSurface`、`assets: []`、`auto_assign_access: false`、`business_account_task_ids: [...taskIds]`、`use_detailed_coded_exception: true`、`expiry_time: 0`、`is_spark_permission: false`、`client_timezone_id: resolveClientTimezoneId(input)`）；
  - 严格以 `data.business_settings_invite_business_users.business_role_requests[0]` 判成功（严禁用 `results` 判成功），支持 `role_request_status` 为 `'PENDING'`（`outcome: 'pending'`）与 `'PENDING_INTEGRITY_REVIEW'`（`outcome: 'pending_integrity_review'`，附 `pendingReviewCount`），其余情况一律返回 `RESULT_UNKNOWN`。

### 3. 同步 `extension/features/bm-workbench.mjs`

- 在 `reviewBmInvite`、`ensureInviteQueue.submit` / `.check` 及 `classifyBmRemovablePerson` 中完整支持 `PENDING_INTEGRITY_REVIEW` 状态（写回执记为「已提交邀请，待平台完整性审核（须采取行动）」且不重试；写前预检对已有 `PENDING_INTEGRITY_REVIEW` 邀请自动跳过；回查命中该状态记完成）；
- 兼容 `926381894526285` 单 task ID 归类为 `EMPLOYEE`，且保持现有测试夹具样本（`388517` / `926381`）行为不变。

### 4. 更新交接索引与新增单元测试

- 同步更新 `docs/HANDOFF-V2-ARCHITECTURE.md` §1.4 的当前已验活契约计数（18 读 + 7 写，注明 `inviteBmMember` 已解锁 `EMPLOYEE`、`ADMIN` 待补齐 10 个 `task_id` 后解锁）。
- 新增单元测试 `tests/bm-live-unlock-contracts.test.mjs`，覆盖：
  1. `session-contracts.json` 与 `contract-adapter.mjs` 双向同步、`validBmInviteConstants` 及 `ADMIN` 缺失时零请求 fail-closed；
  2. `listBmPeopleAndInvites` SSR + 多页 GraphQL 续页（含游标循环/缺失/续页失败保留已读 `complete: false` 与末页非空游标终止）；
  3. `cancelBmInvite` 扁平 `businessRoleRequestID` 与回显 ID 匹配/错配 `RESULT_UNKNOWN`；
  4. `inviteBmMember` `EMPLOYEE` 12 键 `variables.input`、`PENDING` 与 `PENDING_INTEGRITY_REVIEW` 三态回执；
  5. 工作台预检/回查对 `PENDING_INTEGRITY_REVIEW` 的防重与完成判定。
- **兼容性红线**：严禁修改 `extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs`；严禁在 `extension/**/*.mjs` 硬编码任何 `doc_id`。

## 验收标准与门禁命令

- 在仓库根目录执行完整门禁（Chrome QA 须以 `BypassSandbox: true` 运行）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
- 退出码必须为 `0`：5 类静态门禁 `findings: 0`、全量单元测试 `fail 0`、9 组 Chrome QA 全绿（`HTTP(S) 请求 0`、`脚本错误 0`）。
- 交付时将变更清单与实测摘要追加至本票末尾的 Comments 章节。

## Comments

### 2026-12-02 实施交付与全量门禁验收

- **变更文件清单**：
  1. `extension/config/session-contracts.json`：为 `reads.listBmPeopleAndInvites` 新增 `graphqlQueries.pagination`（`BizKitSettingsPeopleTableListPaginationQuery` / `28178642815148308`）；在 `writes` 中新增 `cancelBmInvite`（`BizKitSettingsRemovePendingUserMutation` / `9598002093655175`）与 `inviteBmMember`（`BizKitSettingsInvitePeopleModalMutation` / `39532083969769717`，`constants.inviteOriginSurface: "MBS_INVITE_USER_FLOW"`，`constants.roleTaskIds.EMPLOYEE: ["926381894526285"]`，严禁猜测并留空 `ADMIN`）。
  2. `extension/contract-adapter.mjs`：`sessionOperations` 补入 `'inviteBmMember'` 与 `'cancelBmInvite'`；新增 `validBmInviteConstants()` 并在 `supportedSession()` 补充 `listBmPeopleAndInvites`、`cancelBmInvite`、`inviteBmMember` 契约校验。
  3. `extension/transports/bm-session-transport.mjs`：
     - `normalizeBmPersonEdge` 将 `PENDING_INTEGRITY_REVIEW` 识别为 `kind: 'invite'`；
     - `handleListBmPeopleAndInvites` 保留 SSR preload 首屏并接入 `graphqlQueries.pagination` 13 键入参多页续页，遇 `GLOBAL_STOP_CODES` 立即返回失败，游标缺失/重复或普通续页异常保留已读行并返回 `complete: false` 与白名单诊断；
     - `handleCancelBmInvite` 的 `graphql` 分支发送扁平单键 `variables: { businessRoleRequestID: inviteId }`（无 `input` 包装）并严格校验 `removed_business_role_request_id === inviteId`，缺失或错配一律 fail-closed 返回 `RESULT_UNKNOWN`；
     - `handleInviteBmMember` 的 `graphql` 分支先查 `contract.constants.roleTaskIds[role]`（如真实模式传 `ADMIN` 立即零网络请求 fail-closed 返回 `CONTRACT_UNCONFIGURED`），`EMPLOYEE` 构造 12 键 `variables.input` 并严格以 `business_role_requests[0]` 判成功（支持 `PENDING` 与 `PENDING_INTEGRITY_REVIEW`），严禁以 `results` 判成功。
  4. `extension/features/bm-workbench.mjs` 与 `extension/features/bm-management.mjs`：完整支持 `PENDING_INTEGRITY_REVIEW`（预检跳过、写回执展示「须采取行动」且不重试、回查记完成、`classifyBmRemovablePerson` 归类为 `invite`）；更新 `inferBmMemberRole` 支持单 `926381894526285` 归类为 `EMPLOYEE` 并保持旧夹具（`388517` / `926381`）兼容；`reviewBmInvite` 在真实模式选 `ADMIN` 时预检提示未解锁并禁用确认。
  5. `docs/HANDOFF-V2-ARCHITECTURE.md`：更新 §1.4 契约计数为 18 读 + 7 写并注明 `inviteBmMember` 仅解锁 `EMPLOYEE`（`ADMIN` 待补齐 10 个 `task_id`），§4 补入 `bm-live-unlock-contracts`。
  6. `tests/bm-transport-and-queue.test.mjs` 与 `tests/bm-live-unlock-contracts.test.mjs`：同步已验活契约断言，并新增覆盖契约同步/常量校验/`ADMIN` 零请求阻断、SSR+多页 GraphQL 分页、`cancelBmInvite` 扁平入参与回显校验、`inviteBmMember` 12 键入参与三态回执及工作台 `PENDING_INTEGRITY_REVIEW` 全流程单测。
- **兼容性红线核对**：未修改 `extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs`；`extension/**/*.mjs` 零硬编码 `doc_id`。
- **完整门禁实测**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`，`BypassSandbox: true`，总耗时 `83480 ms`）：
  - 静态门禁扫描（5 类）：`PASS`（`doc_id 零硬编码`、`契约漂移`、`脱敏泄漏`、`Chrome QA 注册一致性`、`任务票 Comments 完整性` 全部 `findings: 0`）。
  - 全量单元测试（`node --test "tests/*.test.mjs"`）：`PASS`（`exit=0`，`fail 0`）。
  - 9 组 Chrome 隔离 QA（`chrome-smoke`、`chrome-queue`、`chrome-lookup`、`chrome-share`、`chrome-accept`、`chrome-assign`、`chrome-bm`、`chrome-page`、`chrome-bm-add-page`）：`9/9 PASS`（全部输出 `HTTP(S) 请求 0，脚本错误 0`）。
  - 汇总：`exit=0`，`失败项：0`。
