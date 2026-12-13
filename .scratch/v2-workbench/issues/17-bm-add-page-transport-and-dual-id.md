# 17 BM 增加主页传输基座、3 跳双 ID 互证与 2FA 熔断映射

Status: ready-for-agent
Blocked by: 09, 12

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（用户故事 11–12、§4.3、§4.7、Out of Scope）
- 现网抓包契约：[DSH-1 BM 增加主页两条契约实测（脱敏）](../../bm-add-page/contracts.md)（§1、§2.2–2.3、§7.1–7.4）
- 规范与领域规则：[编码与架构规范](../../../CODING_STANDARDS.md) · [领域文档工程验收规则](../../../docs/agents/domain.md#工程验收规则)
- 前置基座：[09-bm-transport-and-v2-batch-queue.md](09-bm-transport-and-v2-batch-queue.md)

## 实施范围

### 1. 扩展 `extension/transports/session-base.mjs`

- 在 `hasReauthChallenge(error)` 中补充检查 `error.description?.challenge_type`（对应 DSH-1 §7.3 现网实测 `errors[0].description.challenge_type === "reauth"`），保持向后兼容与原有返回值/函数签名不变。

### 2. 双向同步 `extension/contract-adapter.mjs` 与 `extension/config/session-contracts.json`

- 在 `extension/contract-adapter.mjs` 的 `BM_SESSION_OPERATIONS` 与 `sessionOperations` 中新增 3 项已由 DSH-1 现网验活的 BM 增加主页操作：
  - `resolveBmPage`（读，`GET`）
  - `claimBmPage`（写，`POST`）
  - `requestBmPageAccess`（写，`POST`）
- 在 `extension/config/session-contracts.json` 中严格双向登记这 3 项（全部 `channel: "browser-session"`、`apiVersion: "v16.0"`、`strategy: "graphql"`）：
  - `reads.resolveBmPage`：`path: ["latest", "settings", "pages"]`，`graphql: { friendlyName: "BizKitSettingsClaimPageSelectionTypeaheadQuery", docId: "27128708340114788" }`。
  - `writes.claimBmPage`：`path: []`，`graphql: { friendlyName: "BizKitSettingsClaimPageMutation", docId: "27720923774230959" }`。
  - `writes.requestBmPageAccess`：`path: []`，`graphql: { friendlyName: "BizKitSettingsRequestPageAccessMutation", docId: "10033536553333424" }`，`graphqlQueries: { roleTasks: { friendlyName: "BizKitSettingsRequestPageSelectRoleStepQuery", docId: "26846567001663749" } }`，`constants` 外置 DSH-1 §7.4 验活的 `taskCatalogs` 与 `defaultTaskKeys`：
    - `PROFILE_PLUS_DELEGATE_PAGE` 全部 11 项 `task_id` 映射（`PROFILE_PLUS_FULL_CONTROL` `290727579301631`、`PROFILE_PLUS_MANAGE` `2565488997052663`、`PROFILE_PLUS_FACEBOOK_ACCESS` `461340961883703`、`PROFILE_PLUS_CREATE_CONTENT` `556750461849806`、`PROFILE_PLUS_MODERATE` `275298030109664`、`PROFILE_PLUS_MESSAGING` `696659004201852`、`PROFILE_PLUS_ADVERTISE` `270956550540539`、`PROFILE_PLUS_ANALYZE` `794616964377599`、`PROFILE_PLUS_REVENUE` `997951390947110`、`PROFILE_PLUS_CREATIVE_MANAGEMENT` `1370797498202499`、`PROFILE_PLUS_CREATOR_MANAGEMENT` `967977242754531`），以及 `softImpliedTasks: { PROFILE_PLUS_ADVERTISE: ["794616964377599"] }`；
    - `LEGACY_PAGE` 变体 `task_id` 映射（`ADVERTISE`: `"2012064802375865"`、`ANALYZE`: `"1664540536918255"` 等）；
    - `defaultTaskKeys: ["ANALYZE", "ADVERTISE"]`。
- 在 `supportedSession()` 中补充校验：
  - `resolveBmPage` 与 `claimBmPage` 必须满足 `validGraphqlRef(contract.graphql)`；
  - `requestBmPageAccess` 必须满足 `validGraphqlRef(contract.graphql)`、`validGraphqlRef(contract.graphqlQueries?.roleTasks)` 及有效的 `constants.taskCatalogs`。
- **安全红线**：严禁在 `session-contracts.json` 或任何扩展源码中登记或调用 2FA 发码/校验 mutation（`useTwoStepVerificationSendCodeMutation`、`useTwoFactorLoginValidateCodeMutation`、`TwoStepVerificationRootQuery`）；扩展仅负责检测阻断并触发 `SECURITY_CHALLENGE`，绝不自动代填或绕过 2FA。
- **兼容性红线**：严禁修改 `extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs` 与 `qa/*`。

### 3. 扩展 `extension/transports/bm-session-transport.mjs`

- 扩展 `callBizGraphql` 支持可选 `cometReq` 与 `crn` 表单字段（现有 BM 操作保持默认值不变；BM 增加主页相关 GraphQL 传入 `cometReq: '11'` 与 `crn: 'comet.bizweb.BusinessCometBizSuiteSettingsPagesRoute'`）。
- 新增 **`resolveBmPage`** 处理器（支持「3 跳解析模式」与「写后回查模式」）：
  - **3 跳解析模式**（遵循 DSH-1 §7.1）：
    - **Hop 1**：`POST https://business.facebook.com/pages/typeahead/ajax/?business_id={bmId}`（表单包含非空 `value`、`existing_ids=`、`max_results=15`、`business_id`、`exclude_owned_pages=true`、`include_delegate_pages=true` 及 `fb_dtsg` / `lsd` / `jazoest` 等）；
    - **Hop 2**：`POST https://business.facebook.com/ajax/typeahead/search.php?business_id={bmId}`（表单包含非空 `value`、`filter[0]=page`、`viewer={accountId}`、`enable_profile_plus=true`、`get_delegate_page_id=true`、`exclude_owned_pages=true`、`max_results=15`、`include_delegate_pages=true`）；
    - **Hop 3**：通过 `callBizGraphql` 调用 `contract.graphql`（`BizKitSettingsClaimPageSelectionTypeaheadQuery`），入参 `{ pageID: pageInternalId, businessID: bmId, isMMAPageClaim: false, isMMAPageTransfer: false }`；
    - 必须调用 `assertFiveWayAssetIdentity`（来自 `session-base.mjs`）以 `(accountId, bmId, 'page', profileId, pageInternalId)` 完成候选集与 Hop 3 详情的五项强互证；缺少任一 ID、存在一对多歧义或与 Hop 3 回显不符时一律 fail-closed 返回 `READ_FAILED`，严禁直接把外部 `profile_id` 充当 `pageID`。
  - **写后回查模式**（`input.readback === true` 且传入已核验的 `profileId` 与 `pageInternalId`）：直跑 Hop 3 并同样经 `assertFiveWayAssetIdentity` 校验，返回最新 `ownerBusiness`、`permissionToClaim`、`businessObjectAssetTypeVariant`、`isMixedPermission` 与 `dualIdVerified: true`。
- 新增 **`claimBmPage`** 处理器：
  - 写前强制校验 `isNumericId(input.pageInternalId)`、`isNumericId(input.profileId)` 与 `input.dualIdVerified === true`（缺失或未互证直接 fail-closed 返回 `INVALID_INPUT` 且零网络请求）；
  - 通过 `callBizGraphql` 提交 `contract.graphql`，`variables` 严格对齐 DSH-1 §2.3（`businessID`、`pageID: pageInternalId`、`claimingEntryPoint: "BIZWEB_SETTINGS"`、`igAuthCode: ""`、`igOIDCToken: ""`、`shouldRemoveDirectUsersBeforeClaiming: "KEEP"`、`selectedFBUserID: null`、`isMMAPageTransfer: false`、`qplJoinID`）；
  - 保守回执（遵循 `CODING_STANDARDS.md` §2.4 与 DSH-1 `CONFIRMED_ABSENT_IN_CAPTURE`）：命中 `2136001` / `challenge_type: "reauth"` 返回 `SECURITY_CHALLENGE`；响应体明确含归属/成功确认字段时返回 `{ outcome: 'claimed', acknowledged: true }`，明确待审批时返回 `{ outcome: 'pending_approval', acknowledged: true }`，空体或叶子确认字段缺失时保守返回 `RESULT_UNKNOWN`（严禁仅凭 HTTP 200 伪造肯定回执）。
- 新增 **`requestBmPageAccess`** 处理器：
  - 写前强制校验 `pageInternalId`、`profileId`、`dualIdVerified === true`、`variant`（`PROFILE_PLUS_DELEGATE_PAGE` / `LEGACY_PAGE`）及请求的权限键列表；按 `contract.constants.taskCatalogs[variant]` 映射为纯数字 `permitted_task_ids`（对 `PROFILE_PLUS_DELEGATE_PAGE` 选择 `ADVERTISE` 时自动补齐 `softImpliedTasks` 对应的 `ANALYZE` 任务 ID；未知变体或无法映射时 fail-closed 返回 `INVALID_INPUT`，严禁跨变体混用 `task_id`）；
  - 通过 `callBizGraphql` 提交 `contract.graphql`，`variables.input` 严格对齐 DSH-1 §7.2（`actor_id: gate.accountId`、`client_mutation_id`、`page_id: pageInternalId`、`permitted_task_ids`、`requesting_business_id: bmId`、`should_skip_primary_page_check: true`）；
  - 保守回执：`2136001` / `reauth` 返回 `SECURITY_CHALLENGE`；`data.business_settings_request_page_access` 为空或字段不明返回 `RESULT_UNKNOWN`；明确待审批返回 `{ outcome: 'pending_approval', acknowledged: true }`；明确自动获批返回 `{ outcome: 'approved', acknowledged: true }`。
- 所有新 handler 内部零裸 `throw`、零硬编码 `doc_id`、失败统一走 `normalizeTransportFailure` 与白名单诊断事件。

### 4. 新增单元测试 `tests/bm-add-page-transport.test.mjs`

- 覆盖范围：
  1. `session-contracts.json` 与 `contract-adapter.mjs` 双向同步，以及非法/退役 `doc_id` 拦截；
  2. `resolveBmPage` 3 跳成功互证、一对多歧义阻断、Hop 2 vs Hop 3 ID 错配阻断、缺 ID 阻断与写后回查模式；
  3. `claimBmPage` 未双 ID 互证拦截、严格 `variables` 校验、`2136001` + `description.challenge_type === 'reauth'` 触发 `SECURITY_CHALLENGE`、空体/缺字段返回 `RESULT_UNKNOWN`、明确回执分流；
  4. `requestBmPageAccess` `PROFILE_PLUS_DELEGATE_PAGE` 软蕴含 `ADVERTISE -> ANALYZE` 映射、`LEGACY_PAGE` 隔离、未知变体阻断、`actor_id === accountId` 校验、待审批 vs 自动获批 vs `RESULT_UNKNOWN` 分流；
  5. 全路径零裸 `throw` 与白名单诊断无凭证泄露验证。

## 验收标准与门禁命令

- 在仓库根目录运行静态门禁与全量单元测试（沙盒内可运行）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`，3 项静态门禁 `PASS`（`findings: 0`），全量单元测试 `fail 0`、`skip 0`、`cancelled 0`。
- 交付时将变更文件清单与 `--unit-only` 实测摘要追加至本票末尾的 Comments 章节。

## Comments

- **实施完成（Wave 4 Step 1）**
  - **变更文件清单**：
    - `extension/transports/session-base.mjs`：扩展 `hasReauthChallenge(error)` 支持 `error.description?.challenge_type === "reauth"`。
    - `extension/contract-adapter.mjs`：在 `sessionOperations` 与 `BM_SESSION_OPERATIONS` 双向同步新增 `resolveBmPage`、`claimBmPage`、`requestBmPageAccess`，新增 `validPageAccessConstants()` 校验 `taskCatalogs`（`PROFILE_PLUS_DELEGATE_PAGE` / `LEGACY_PAGE`）、`softImpliedTasks` 与 `defaultTaskKeys`，并在 `supportedSession()` 补充对应校验。
    - `extension/config/session-contracts.json`：登记 `reads.resolveBmPage`、`writes.claimBmPage`、`writes.requestBmPageAccess`（含 `graphqlQueries.roleTasks` 与 `constants.taskCatalogs` / `softImpliedTasks` / `defaultTaskKeys`）；未登记任何 2FA 发码/校验 mutation 或 query。
    - `extension/transports/bm-session-transport.mjs`：扩展 `callBizGraphql` 支持可选 `cometReq` / `crn`（BM 增加主页传入 `11` 与 `comet.bizweb.BusinessCometBizSuiteSettingsPagesRoute`），新增 `handleResolveBmPage`（3 跳解析 + `assertFiveWayAssetIdentity` 五项互证 + `readback: true` 模式）、`handleClaimBmPage`（写前 `dualIdVerified === true` 强制校验、DSH-1 §2.3 `variables`、保守回执与 `2136001` / `reauth` -> `SECURITY_CHALLENGE`）、`handleRequestBmPageAccess`（变体隔离、`ADVERTISE -> ANALYZE` 软蕴含、`actor_id` 绑定、保守回执与 2FA 熔断），全路径无裸 `throw`、无硬编码 `doc_id`。
    - `tests/bm-add-page-transport.test.mjs`：新增单元测试覆盖契约双向同步与安全红线、`resolveBmPage` 3 跳与回查、双 ID 歧义/错配阻断、`claimBmPage` / `requestBmPageAccess` 写前拦截与回执分流、2FA `reauth` 熔断、零裸 `throw` 及白名单诊断零泄露。
  - **门禁实测摘要**（`node scripts/check.mjs --unit-only`）：
    - 退出码：`0`（总耗时 `1253 ms`，失败项 `0`）
    - `[PASS] doc_id 零硬编码扫描`（`87 ms`, `findings: 0`）
    - `[PASS] 契约漂移扫描`（`1 ms`, `findings: 0`）
    - `[PASS] 脱敏泄漏扫描`（`51 ms`, `findings: 0`）
    - `[PASS] 全量单元测试`（`1112 ms`：`tests 406`, `pass 406`, `fail 0`, `cancelled 0`, `skipped 0`）
