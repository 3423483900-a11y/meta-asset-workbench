# 31 Wave 8 实机写/解析协议根治、CAA 密码公钥升级与主页广告资格权威数据源

Status: ready-for-agent
Blocked by: 30

## 背景与上游依据

- 本票源自独立测试窗口受控实机复现与 Meta 原生后台对照抓包报告：[Wave 8 受控实机故障诊断报告](../wave8-live-diagnosis.md)。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [ADR-0002](../../../docs/adr/0002-operation-identifiers.md) · [ADR-0004](../../../docs/adr/0004-browser-session-transport.md) · [ADR-0007](../../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) · [ADR-0008](../../../docs/adr/0008-local-password-envelope-and-controlled-remember-exception.md)。
- **已锁定业务决策**：彻底移除「速推帖子（`promotion_eligible`）」逻辑，仅围绕 Ads Manager 正常广告投放权限与受限状态判定主页投放资格。

---

## 实施范围

### 1. 主页批量授权 CAA 密码加密公钥解析升级（Probe A）

- **实测根因**：`GET https://www.facebook.com/login/`（`credentials: 'omit'`）已下线旧版驼峰 `pubKey` / `PasswordEncryptionKeyStore`，改为蛇形嵌套结构 `caa_password_encryption_data.encryption_data` 与 `password_encryption.encryption_data`（`key_id` 为整数、`public_key` 为 64 位 hex）；同页还存在 `InstagramPasswordEncryption`（`key_id` 为字符串 `"10"`）。
- **修改要求**：
  - `extension/transports/password-envelope.mjs` `extractPasswordPublicKey(source)`（L408–L448）：
    1. 优先匹配 `"caa_password_encryption_data"` 或 `"password_encryption"` 下的 `"encryption_data"` 对象（同时兼容 `key_id` 在前或 `public_key` 在前，以及转义引号 `\"`）；
    2. **严格要求 `key_id` 为裸整数**（`0..255`），严禁匹配字符串 `"key_id":"10"` 的 `InstagramPasswordEncryption`；
    3. 保留对历史 `"pubKey":{"publicKey","keyId"}` 与纯对象入参的向后兼容。
  - 保持 `META_LOGIN_PUBKEY_URL = 'https://www.facebook.com/login/'` 与 `credentials: 'omit'` 不变。

### 2. 脱敏透出平台业务错误码与安全摘要（Probe B）

- **实测根因**：BM 邀请等请求在业务拦截时（如 `code: 4832002` / `summary: "用户无法加入业务账户"`），`classifyMetaError` 直接丢弃错误码与摘要，统一折叠成「平台拒绝了该项操作」。
- **修改要求**：
  - `extension/transports/session-base.mjs` `classifyMetaError(response, error, contract, onAuthFailure)`（L198–L224）：
    1. 在未命中自定义 `contract.errors` 映射、回落到 `ITEM_FAILED` / `READ_FAILED` 且 `Number.isSafeInteger(code)` 时，对 `error.summary` / `error.description_raw` 做严格脱敏（剔除邮箱、`>= 6` 位长数字、URL 及疑似凭证并截断至 `<= 60` 字符）；
    2. 拼接为明确提示，例如 `平台拒绝了该项操作（code 4832002：用户无法加入业务账户）`（无安全摘要时至少附带 `（code ${code}）`）；
    3. 保持 `SECURITY_CHALLENGE`（`2136001`/`reauth`）、`190`、`RATE_LIMIT_CODES` 全局熔断逻辑不变，零 PII/凭证泄漏。

### 3. Relay `@defer` 多段 NDJSON 合并与 BM 人员分页参数对齐（Probe D-1）

- **实测根因**：扩展调用 `BizKitSettingsPeopleTableListPaginationQuery`（`28178642815148308`）未传 `orderBy: 'MOST_RECENTLY_CREATED'`、`first: 10`、`__comet_req: '11'`、`__crn`，导致仅返回 1 个精简 chunk 缺失 `nameColumn`/`statusColumn`/`actionsColumn`；同时原生启用 `@defer` 后响应可能为多行换行分隔 JSON（NDJSON）。
- **修改要求**：
  - `extension/transports/session-base.mjs` `parseJsonBody(text)`（L29–L35）：
    1. 优先尝试单次 `JSON.parse(cleaned)`；
    2. 若解析失败且 `cleaned` 包含多行非空 JSON 对象，逐行 `JSON.parse`（任一非空行非合法 JSON 必须继续抛出 `SyntaxError`，严禁吞错），将后续 chunk 的 `data` 按 `chunk.path` 合并入首块 `data`（**严禁** `__proto__` / `constructor` / `prototype` 路径段防原型链污染），并合并各 chunk 的 `errors[]`。
  - `extension/transports/bm-session-transport.mjs`：
    1. `buildPeoplePaginationVars` 与 `handleListBmPeopleAndInvites`（L1129–L1228）：对齐原生参数 `orderBy: 'MOST_RECENTLY_CREATED'`、`first: 10`、`cometReq: '11'`、`crn: 'comet.bizweb.BusinessCometBizSuiteSettingsBusinessUsersRoute'`；
    2. `normalizeBmPersonEdge`（L318–L374）：新增提取 `hasAdminRemovalUnderIntegrityReview: Boolean(statusCol.has_admin_removal_under_integrity_review)` 与 `pendingBusinessSars: Array.isArray(statusCol.pending_business_sars) ? statusCol.pending_business_sars : []`。

### 4. BM 移除成员接入 `ADDITIONAL_ADMIN_APPROVAL` 双人审批分支（Probe D-2）

- **实测根因**：`GetBusinessSensitiveActionEnumQuery`（`9664231750291365`）在现网返回 `review_process: "ADDITIONAL_ADMIN_APPROVAL"` 时，原生改调 `RequestBusinessRemoveUserReviewMutation`（`31614402864872078`），而扩展直接硬阻断。
- **修改要求**：
  - `extension/config/session-contracts.json`：在 `writes.removeBmMember.graphqlQueries` 中新增 `approvalReview: { friendlyName: "RequestBusinessRemoveUserReviewMutation", docId: "31614402864872078" }`。
  - `extension/contract-adapter.mjs` `supportedSession`（`removeBmMember`，L287–L297）：若配置 `graphqlQueries.approvalReview` 须通过 `validGraphqlRef` 校验（并要求必配）。
  - `extension/transports/bm-session-transport.mjs` `handleRemoveBmMember`（L2190–L2263）：
    1. `reviewProcess === 'NONE'` → 维持既有 `BizKitSettingsRemoveBusinessUserMutation` 直接移除；
    2. `reviewProcess === 'ADDITIONAL_ADMIN_APPROVAL'` → 调用 `RequestBusinessRemoveUserReviewMutation`（`variables: { business_user_id: memberId, verification: 'ADDITIONAL_ADMIN_APPROVAL' }`），校验回执 `xfb_business_settings_request_business_remove_user_review` 含有效 `id` 且 `target_business_user.id === memberId` 与 `has_admin_removal_under_integrity_review === true`，返回 `{ ok: true, data: { bmId, memberId, removed: false, pendingApproval: true, outcome: 'pending_approval', reviewId, acknowledged: true } }`；
    3. 其他未知 `reviewProcess` → 保持 fail-closed 返回 `ITEM_FAILED`。
  - `extension/features/bm-workbench.mjs` `ensureRemoveMemberQueue`（L1422–L1474）：
    1. `submit` 识别 `pendingApproval === true || outcome === 'pending_approval'` 为合法回执 `{ kind: 'receipt', acknowledged: true, receiptId }`；
    2. `check` 回查若列表仍存在该成员且 `hasAdminRemovalUnderIntegrityReview === true`（或 `pendingBusinessSars` 含 `BUSINESS_REMOVE_USER`），判定 `{ kind: 'success', reason: '已提交移除审批请求，待另一位管理员批准', checked: true }`。

### 5. BM 增加主页裸数字 Profile ID 规范化为完整 URL（Probe C）

- **实测根因**：Hop 1 `/pages/typeahead/ajax/` 对裸数字 `profileId` 固定返回 0 条，仅对 `https://www.facebook.com/profile.php?id={profileId}` 精确返回 1 条。
- **修改要求**：
  - `extension/features/bm-workbench.mjs` `parseBmAddPageTargets`（L454–L458）：纯数字输入时将 `query` 规范化为 `` `https://www.facebook.com/profile.php?id=${token}` ``（仍保留 `profileId: token`、`sourceKind: 'id'`）。
  - `extension/transports/bm-session-transport.mjs` `handleResolveBmPage`（L2585–L2597）：当 `rawQuery` 为纯数字或仅传入 `bareNumericRaw` / `expectedProfileId` 时，将发往 Hop 1/Hop 2 的 `searchValue` 规范化为 `` `https://www.facebook.com/profile.php?id=${expectedProfileId || bareNumericRaw || rawQuery}` ``，同时保留五项互证与 `expectedProfileId`/`bareNumericRaw` 强匹配校验。

### 6. 剔除「速推帖子」并升级主页「投放资格」至 `AccountQualityUserPagesWrapper_UserPageQuery`（Probe E）

- **实测根因**：① 用户明确不考虑速推帖子；② 原 `AccountQualityUserAdvertisingIssuesQuery`（`25277872628510453`）对个人主页返回 `[]`，Meta 原生实际使用 `AccountQualityUserPagesWrapper_UserPageQuery`（`25017863421168325`）1 次返回全部 38 颗个人与 BM 主页且 `id` 100% 精确等于 `pageInternalId`。
- **修改要求**：
  - `extension/config/session-contracts.json` 与 `extension/contract-adapter.mjs`：将 `reads.readPageAdsEligibility` 的 `graphql` 与 `graphqlQueries.userPages` 升级为 `AccountQualityUserPagesWrapper_UserPageQuery`（`docId: "25017863421168325"`），保留 `graphqlQueries.businessIssues`（`27708385888845923`）作为补充兜底。
  - `extension/transports/page-session-transport.mjs`：
    1. `handleListPages` `fields` 移除 `promotion_eligible,promotion_ineligible_reason`；
    2. `normalizePageListRow` 彻底删除 `promotionEligible` 逻辑，仅保留客观广告基础信号（`isPermanentlyClosed` → `'restricted'`、`isPublished === false` → `'unpublished'`、非空 `tasks` 缺 `'ADVERTISE'` → `'no-ad-permission'`，保留夹具字符串 `'eligible'`/`'restricted'`，其余 `null`）；
    3. `normalizeRestrictionInfo` 扩展识别 `APPEAL_REJECTED` 为 `isRestricted: true` 并兼容字符串格式 `restriction_date`（如 `"2026-10-10"`）；
    4. `handleReadPageAdsEligibility` 优先向 `BIZ_GRAPHQL_URL` 发送 1 次 `AccountQualityUserPagesWrapper_UserPageQuery`（`variables: { assetOwnerId: gate.accountId }`, `priority: 'low'`）读取 `data.userData.pages_can_administer[]`（按 `pageInternalId` 写入 `byPageId`），仅对未被覆盖的 BM（或 `userPages` 非致命失败时）再补发 `AccountQualityBusinessAdvertisingIssuesQuery`。
  - `extension/features/page-workbench.mjs`：合并 `readPageAdsEligibility` 时移除 `promotionEligible` 分支。

### 7. 文档与回归测试

- 更新 `docs/HANDOFF-V2-ARCHITECTURE.md` §1.4，同步既有单测（`tests/bm-live-unlock-contracts.test.mjs`、`tests/page-live-unlock-contracts.test.mjs`、`tests/wave7-p0-live-fixes.test.mjs` 等），并新增 `tests/wave8-live-protocol-fixes.test.mjs` 完整覆盖上述 6 项修复的正反例。

---

## 兼容性与安全红线

- 严禁修改 `extension/shell.css`、`extension/ui/*`、`extension/features/*-management.mjs`、`qa/chrome-*.mjs`（留待 `#32`）。
- 严禁触碰或修改任何广告账户写逻辑，严禁削弱高敏写队列 `5–12s` 间隔与五项互证边界；`extension/**/*.mjs` 零硬编码 `doc_id`。

## 验收标准与门禁命令

- 执行轻量门禁（标准沙盒即可）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`（5 类静态门禁 `findings: 0`，全量单元测试 `fail 0` / `skip 0` / `cancelled 0`）。
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节下（禁止重复 `## Comments` 标题），并以 **Markdown** 输出交付报告。

## Comments


### 2026-12-03 实施与门禁验收摘要

1. **CAA 密码公钥解析升级**（[password-envelope.mjs](../../../extension/transports/password-envelope.mjs)）：`extractPasswordPublicKey` 优先匹配 `caa_password_encryption_data.encryption_data` 与 `password_encryption.encryption_data`（兼容键值顺序及 `\"` 转义），严格校验 `key_id` 为 `0..255` 裸整数，避开 `InstagramPasswordEncryption` 字符串 `"key_id": "10"`，并保留旧 `pubKey` 驼峰与对象入参兼容。
2. **脱敏透出平台错误码与安全摘要**（[session-base.mjs](../../../extension/transports/session-base.mjs)）：`classifyMetaError` 回落 `ITEM_FAILED` / `READ_FAILED` 且 `Number.isSafeInteger(code)` 时，剥离邮箱、`>= 6` 位长数字、URL 及凭证并截断至 `<= 60` 字符后拼接至提示。
3. **Relay `@defer` NDJSON 合并与 BM 人员分页参数对齐**（[session-base.mjs](../../../extension/transports/session-base.mjs)、[bm-session-transport.mjs](../../../extension/transports/bm-session-transport.mjs)）：`parseJsonBody` 支持多行 `@defer` NDJSON 按 `chunk.path` 合并 `data` 与聚合 `errors[]`（拦截 `__proto__`/`constructor`/`prototype` 并保留 `SyntaxError`）；`buildPeoplePaginationVars` 与 `handleListBmPeopleAndInvites` 对齐 `orderBy: 'MOST_RECENTLY_CREATED'`、`first: 10`、`__comet_req: '11'`、`__crn`；`normalizeBmPersonEdge` 提取 `hasAdminRemovalUnderIntegrityReview` 与 `pendingBusinessSars`。
4. **BM 移除成员 `ADDITIONAL_ADMIN_APPROVAL` 双人审批流**（[session-contracts.json](../../../extension/config/session-contracts.json)、[contract-adapter.mjs](../../../extension/contract-adapter.mjs)、[bm-session-transport.mjs](../../../extension/transports/bm-session-transport.mjs)、[bm-workbench.mjs](../../../extension/features/bm-workbench.mjs)）：登记 `approvalReview`（`RequestBusinessRemoveUserReviewMutation`），保留 `NONE` 直接移除与未知状态 fail-closed，并在审批回执及回查阶段识别 `hasAdminRemovalUnderIntegrityReview === true` / `BUSINESS_REMOVE_USER`。
5. **BM 增加主页裸数字 Profile ID URL 规范化**（[bm-workbench.mjs](../../../extension/features/bm-workbench.mjs)、[bm-session-transport.mjs](../../../extension/transports/bm-session-transport.mjs)）：`parseBmAddPageTargets` 与 `handleResolveBmPage` 将裸数字 `profileId` 规范化为 `https://www.facebook.com/profile.php?id=<id>` 发往 Hop 1/Hop 2，保留五项互证。
6. **彻底剔除速推帖子并升级 `readPageAdsEligibility`**（[session-contracts.json](../../../extension/config/session-contracts.json)、[contract-adapter.mjs](../../../extension/contract-adapter.mjs)、[page-session-transport.mjs](../../../extension/transports/page-session-transport.mjs)、[page-workbench.mjs](../../../extension/features/page-workbench.mjs)）：主查询升级为 `AccountQualityUserPagesWrapper_UserPageQuery` 并保留 `businessIssues` 补充兜底；移除 `promotion_eligible`/`promotion_ineligible_reason`/`promotionEligible`；扩展 `APPEAL_REJECTED` 与字符串 `restriction_date` 识别。
7. **文档与回归测试**：同步 [HANDOFF-V2-ARCHITECTURE.md](../../../docs/HANDOFF-V2-ARCHITECTURE.md) 与既有契约/回归单测，新增 [wave8-live-protocol-fixes.test.mjs](../../../tests/wave8-live-protocol-fixes.test.mjs)。
8. **门禁实测**：执行 `node scripts/check.mjs --unit-only` 退出码 `0`（5 类静态门禁 `findings: 0`；全量单元测试 `pass 469` / `fail 0` / `skip 0` / `cancelled 0`）。
