# 28 Wave 7 P0 现网阻断修复与主页「投放资格」真实数据源接入

Status: ready-for-agent
Blocked by: 27

## 背景与上游依据

- 本票源自实机联调问题清单（⑤ ⑥ ⑦ ③）与 100% 脱敏现网只读诊断报告：[Wave 7 实机只读诊断报告](../wave7-live-diagnosis.md)。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [ADR-0002](../../../docs/adr/0002-operation-identifiers.md) · [ADR-0004](../../../docs/adr/0004-browser-session-transport.md) · [ADR-0005](../../../docs/adr/0005-browser-session-bizkit-dataset-semantics.md) · [ADR-0007](../../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) · [V2 架构索引](../../../docs/HANDOFF-V2-ARCHITECTURE.md)。
- **定向解冻批准**：用户已明确批准本票对 `extension/meta-session-transport.mjs` 进行定向最小修补，须严格守住全部 V1 安全铁律与既有 `447` 项单测零回退。

---

## 实施范围

### 1. 像素管理「分配像素」`AGENCY` 共享像素误阻断修复（问题 ⑤ · Probe 1）

- **实测根因**：`BizKitSettingsBusinessAssetsListPaginationQuery`（`28742733598710547`）对 `OWNER` 与 `AGENCY` 边均不返回 `owning_business` 字段（`CONFIRMED_ABSENT_IN_CAPTURE`），而 `readReceiverPermissions`（`extension/meta-session-transport.mjs:2051-2057`）强制要求 `numericId(matched.owningBusiness.id)` 为真，导致所有 `client_pixels`（`AGENCY`）恒返回 `READ_FAILED` 并被 `validateAssignSelection` 拦死。同时 `listPixels` 查回了 `owner_business` 与 `permitted_tasks` 却未在映射中保留。
- **修改要求**：
  1. `extension/meta-session-transport.mjs` `readReceiverPermissions`（L2048–L2058）：
     - 将 `isAgencyGranted` 更新为：
       `matched.relationshipToBusiness === 'AGENCY' && matched.viewerPermissionRequestStatus === 'GRANTED' && (!matched.owningBusiness.hasRawId || matched.owningBusiness.id !== targetBmId)`。
     - 严格保留 fail-closed 边界：当 `owningBusiness.hasRawId && owningBusiness.id === targetBmId`（自相矛盾的代理归属）、`viewerPermissionRequestStatus !== 'GRANTED'`、或 `verifyDatasetBanner` 对象互证失败时，仍必须返回 `READ_FAILED`。
  2. `extension/meta-session-transport.mjs` `listPixels`（L573–L579）：
     - 保留已从 `owned_pixels` / `client_pixels` 查回的白名单只读字段：`ownerBmId`（仅数字 ID）、`ownerBmName`（字符串）、`pixelSourceEdge: isClient ? 'client' : 'owned'`、`permittedTasks`（当 `Array.isArray(row.permitted_tasks)` 时做字符串清洗映射）。
  3. `extension/features/pixel-workbench.mjs`（L575–L576 及导出方法）：
     - `creatorBmId` / `creatorBmName` 增加 `item.ownerBmId` / `item.ownerBmName` 兜底；
     - 新增 `reverifySelectedPixels({ signal })` 方法，对当前已勾选像素按需重跑 `readReceiverPermissions` 刷新其 `verificationStatus` / `verificationLabel` / `verificationReason` 并通知视图。
  4. `extension/features/pixel-management.mjs` `openAssignDrawer`（L574–L611）：
     - 当 `preCheck.code === 'INELIGIBLE_PIXELS'` 时，不仅展示顶部错误提示，还在抽屉内逐条列出被阻断像素的 `pixelId`、`verificationLabel` 与具体 `verificationReason`，并提供「重新核验所选像素」按钮（`id: 'pixel-assign-reverify'`），点击后调用 `model.reverifySelectedPixels({ signal: ctrl.signal })` 并自动重跑 `init()`。
  5. **既有单测同步**：更新 `tests/meta-session-transport.test.mjs:3864-3914`（`S3-04b` 用例 1），按 Probe 1 实测事实调整为：`AGENCY + GRANTED + owningBusiness: null` 正常通过 `readReceiverPermissions`，而 `AGENCY + GRANTED + owningBusiness: { id: '20002' }`（归属冲突）与 `AGENCY + viewerPermissionRequestStatus: 'PENDING'` 必须保持 `READ_FAILED`。

### 2. BM 邀请写前防重预检报错修复（问题 ⑦ · Probe 2）

- **实测根因**：① `GET /latest/settings/business_users?business_id={bm_id}` 现网被 `302` 重定向至 `/security/twofactor/reauth/?...`，返回无 `data-sjs` 的壳页，而 `detectAuthPageIssue` 未识别该路径；② 已登记的 `BizKitSettingsPeopleTableListPaginationQuery`（`28178642815148308`）传 `orderBy: ""` 会触发 `code: 1675012`（`noncoercible_variable_value`），改为 `orderBy: null` + `cursor: null` 可直接返回第 1 页完整人员与邀请数据。
- **修改要求**：
  1. `extension/session-provider.mjs` `detectAuthPageIssue`（L143）：
     - 扩展路径正则匹配 `/^\/security\/twofactor\/reauth(?:\/|$)/i`，命中即返回 `failure('SECURITY_CHALLENGE', '当前身份需要完成平台安全验证')`。
  2. `extension/contract-adapter.mjs` `supportedSession`（L256–L260）：
     - 允许 `listBmPeopleAndInvites` 采用 `strategy === 'graphql'`（要求 `validGraphqlRef(contract.graphql)` 且 `validGraphqlRef(contract.graphqlQueries?.pagination)`），同时保留对 `strategy === 'ssr-preload'`（要求 `validGraphqlRef(contract.graphqlQueries?.pagination)`）的向后兼容。
  3. `extension/config/session-contracts.json`：
     - 将 `reads.listBmPeopleAndInvites` 升级为 `strategy: "graphql"`，保留 `path: ["latest", "settings", "business_users"]`，补充 `graphql: { friendlyName: "BizKitSettingsPeopleTableListPaginationQuery", docId: "28178642815148308" }`，保留 `graphqlQueries.pagination`。
  4. `extension/transports/bm-session-transport.mjs`：
     - `normalizeBmPersonEdge`（L318–L374）：兼容 Probe 2 实测 GraphQL 节点字段（`userInfoForSelection.{id,name,email,permitted_business_account_tasks}`、`nameColumn.{id,name,email,pending_email,invited_email,invited_name}`、`statusColumn.{email,pending_email}`、`actionsColumn.{businessUserID,email,pendingEmail}`、`bulkUpdatePermissionsData.permitted_business_account_tasks`），保持去重与 `PENDING` / `PENDING_INTEGRITY_REVIEW` 邀请识别逻辑；
     - `handleListBmPeopleAndInvites`（L1107–L1295）：将 GraphQL 分页变量 `orderBy` 由 `''` 修正为 `null`；当 `contract.strategy === 'graphql'` 时，首页直接以 `cursor: null`、`first: 20`、`orderBy: null` 调用 `BizKitSettingsPeopleTableListPaginationQuery` 并将后续页衔接至现有游标翻页循环（同时校验 `node.id === bmId` 与 `has_next_page`）；保留 `strategy === 'ssr-preload'` 分支兼容性（续页同样传 `orderBy: null`，并经更新后的 `detectAuthPageIssue` 识别 `/security/twofactor/reauth/`）。
  5. **既有单测同步**：更新 `tests/bm-live-unlock-contracts.test.mjs:146, 370`（断言 `strategy === 'graphql'`、`orderBy === null`，并同时覆盖 GraphQL 首页直出多页与 SSR 兼容分支）。

### 3. 主页批量授权「预览授权清单」无反应与静默吞错修复（问题 ⑥ · Probe 3）

- **实测根因**：① `handleResolvePageTargetUser`（`extension/transports/page-session-transport.mjs:971-977`）在未切出 `i_user` Cookie 的个人主账号上下文下强传 `av = __user = {page_profile_id}`，导致 Meta 返回 `HTTP 200` / `data: null`；实测传 `av = __user = {uid}` 无需切 `i_user` 即可直接成功返回 `profile_plus_user_search`。② `runBulkReview()`（`extension/features/page-management.mjs:303-315`）写入错误提示后立即调用 `syncBulkInputs()`，而 `syncBulkInputs()` 第 207 行在输入合法时无条件执行 `alertEl.textContent = ''`，同一微任务内把错误清空。
- **修改要求**：
  1. `extension/transports/page-session-transport.mjs` `handleResolvePageTargetUser`（L970–L984）：
     - 先读取 `const activeProfileId = typeof sessionProvider.getActiveProfileId === 'function' ? await sessionProvider.getActiveProfileId() : null;`；
     - 仅当 `isNumericId(profileId) && activeProfileId === profileId` 时向 `callWwwGraphql` 传入 `av: profileId`；否则传 `av: undefined`（由 `callWwwGraphql` 自动使用当前 `gate.accountId` 即 `{uid}` 作为 `av` 与 `__user`）。
  2. `extension/features/page-management.mjs` `openAuthDrawer`（L187–L324）：
     - 拆分异步预览报错状态 `reviewErrorMessage` 与本地输入校验状态：`syncBulkInputs()` 仅更新本地输入校验提示，**严禁**清空尚未因用户输入变化而失效的 `reviewErrorMessage`（仅在 `targetsInput` / `passwordInput` 发生 `input` 事件或发起新一轮 `runBulkReview()` 时清零 `reviewErrorMessage`）；
     - 预览失败或抛错时，显式写入 `alertEl.dataset.tone = 'error'` 并调用 `alertEl.scrollIntoView?.({ block: 'nearest' })` 确保错误可见；请求期间 `reviewBtn.textContent = '核对中…'`，结束或失败时恢复为 `'预览授权清单'`。
  3. **既有单测同步**：更新 `tests/page-live-unlock-contracts.test.mjs:411-412, 1288-1289`，核对未切 `i_user`（`getActiveProfileId()` 为 `null`）时 `av === '10001'` / `__user === '10001'`，并新增用例核对已切入主页（`getActiveProfileId()` 返回 `'880001'`）时 `av === '880001'`。

### 4. 公共主页「投放资格」真实数据源接入（问题 ③ · Probe 4）

- **实测结论**：① `/v18.0/me/accounts` 原生支持 `promotion_eligible,promotion_ineligible_reason,can_post,is_permanently_closed`（`ads_eligibility` 仅含 `live_shopping` 子项，不可当作主页投放资格）；② Meta 业务支持中心通过 `AccountQualityUserAdvertisingIssuesQuery`（`25277872628510453`）与 `AccountQualityBusinessAdvertisingIssuesQuery`（`27708385888845923`）返回 `advertising_restriction_info.{is_restricted, status, restriction_date, restriction_type}`。
- **修改要求**：
  1. `extension/contract-adapter.mjs` 与 `extension/config/session-contracts.json`：
     - 将 `'readPageAdsEligibility'` 纳入 `sessionOperations` 与 `PAGE_SESSION_OPERATIONS`；
     - 在 `supportedSession()` 中校验 `readPageAdsEligibility`（`strategy === 'graphql'`、`path.length === 0`、`validGraphqlRef(contract.graphql)`、`validGraphqlRef(contract.graphqlQueries?.userIssues)`、`validGraphqlRef(contract.graphqlQueries?.businessIssues)`）；
     - 在 `session-contracts.json` `reads` 中登记 `readPageAdsEligibility`（`apiVersion: "v18.0"`、`method: "GET"`、`strategy: "graphql"`、`path: []`、`graphql` 与 `graphqlQueries.userIssues` 指向 `AccountQualityUserAdvertisingIssuesQuery` / `25277872628510453`、`graphqlQueries.businessIssues` 指向 `AccountQualityBusinessAdvertisingIssuesQuery` / `27708385888845923`）。
     - 同步更新 `extension/features/page-management.contracts.json`、`extension/features/page-fixtures.mjs`（补充 `readPageAdsEligibility` 夹具）、`tests/page-live-unlock-contracts.test.mjs:33, 35`（`reads` 计数与 `PAGE_SESSION_OPERATIONS.size === 9`）及 `docs/HANDOFF-V2-ARCHITECTURE.md` §1.4。
  2. `extension/transports/page-session-transport.mjs`：
     - `handleListPages`（L710）：将 `fields` 调整为 `id,name,additional_profile_id,category,tasks,is_published,verification_status,promotion_eligible,promotion_ineligible_reason,can_post,is_permanently_closed,business{id,name}`（不再把无效的 `ads_eligibility` 文本当作资格）；
     - `normalizePageListRow`（L171–L196）：保留测试夹具字符串 `'eligible'` / `'restricted'`；现网数据按基础事实给出首屏初判（严禁假阳性）：`is_permanently_closed === true` → `'restricted'`；`is_published === false` → `'unpublished'`；`promotion_eligible === false` → `'restricted'`（附 `promotion_ineligible_reason`）；非空 `tasks` 缺失 `'ADVERTISE'` → `'no-ad-permission'`；`promotion_eligible === true` → `'eligible'`；否则 `null`；
     - 新增 `handleReadPageAdsEligibility`：向 `https://business.facebook.com/api/graphql/`（复用 `verifyScopeAndGate` 前置与异步后二次校验 + `getDtsgTokens`）发送 1 次 `AccountQualityUserAdvertisingIssuesQuery`（`variables: { startTime }`，提取 `admined_pages.nodes[]`）与按去重 `bmIds`（受控并发 `≤ 3`）发送 `AccountQualityBusinessAdvertisingIssuesQuery`（`variables: { assetOwnerId: bmId, startTime }`，提取 `owned_pages.nodes[]` 与 `client_pages.nodes[]`），按 `node.id` 汇总 `advertising_restriction_info`，返回 `{ ok: true, data: { byPageId, partialFailures } }`（全局停发错误立即中止并透传，单 BM 非致命失败计入 `partialFailures` 不拖垮整页）。
  3. `extension/features/page-workbench.mjs`：
     - `updatePages()` 在 `/me/accounts` 拉取完成后**立即渲染首屏列表**，随后异步非阻塞触发 `readPageAdsEligibility`（受 `updateGeneration` 与 `signal`/`sessionSignal` 保护，旧请求自动失效），将权威 `advertising_restriction_info` 合并回 `state.pages`：
       - 若 `is_restricted === true` 或 `status` 属于 `['VANILLA_RESTRICTED', 'APPEAL_TIMEOUT']` → 更新为 `'restricted'`（附 `restrictionType` / `status` 说明）；
       - 若 `is_restricted === false && status === 'NOT_RESTRICTED'` 且当前行未被标记为 `unpublished` / `no-ad-permission` / `promotionEligible === false` / `isPermanentlyClosed === true` → 更新为 `'eligible'`；
       - 合并后调用 `notify()` 自动刷新表格徽章。
  4. `extension/features/page-management.mjs`：
     - 扩展 `eligibilityBadgeClass()` 与 `eligibilityLabel()` 支持 `'unpublished'`（`未发布`）与 `'no-ad-permission'`（`无广告权限`），并在徽章 `span` 上挂载 `title: row.adsEligibilityReason || ''`。

### 5. 新增回归测试文件 `tests/wave7-p0-live-fixes.test.mjs`

- 按 `/tdd` 红绿重构完整覆盖上述 4 项修复的正反用例：
  1. 像素 `AGENCY + GRANTED` 缺 `owning_business` 允许 `readReceiverPermissions` 与分配、`AGENCY + owning_business === targetBmId` 仍拦截、`listPixels` 保留 `ownerBmId`/`permittedTasks`、`pixel-workbench` `reverifySelectedPixels` 刷新状态；
  2. `detectAuthPageIssue` 拦截 `/security/twofactor/reauth/` 为 `SECURITY_CHALLENGE`、`listBmPeopleAndInvites` GraphQL 首页直出 + `orderBy: null` + 续页翻页 + SSR 兼容分支；
  3. `resolvePageTargetUser` 未切 `i_user` 时传 `av = __user = {uid}`、切入后传 `{profileId}`，以及 `page-management` 预览失败时不吞错；
  4. `readPageAdsEligibility` 契约校验、`handleListPages` 新字段映射、`AccountQuality*` 合并（含 `VANILLA_RESTRICTED` 覆盖、基础负面事实不被覆盖、单 BM 部分失败容错）。

---

## 兼容性与安全红线

- 严禁修改 `extension/config/fixture.json`、`extension/net-rules.mjs`、`qa/chrome-*.mjs` 与 `extension/shell.css` / `extension/ui/flows.css` 布局样式（留待 `#30`）。
- 仅允许对 `extension/meta-session-transport.mjs` 实施本票明确的 `readReceiverPermissions` 与 `listPixels` 最小修补，严禁削弱任何 V1 边界防线（双 ID 互证、游标循环检测、全局熔断）。
- `extension/**/*.mjs` 零硬编码 `doc_id`；严禁出现任何真实数字 ID、邮箱或凭证。
- 本票暂不做性能并发重构（留待 `#29`）与大文件拆分。

## 验收标准与门禁命令

- 运行轻量门禁（标准沙盒即可）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`：5 类静态门禁 `findings: 0`，全量单元测试（含既有同步用例与新增 `tests/wave7-p0-live-fixes.test.mjs`）`fail 0` / `skip 0` / `cancelled 0`。
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节（禁止重复 `## Comments` 标题），并以 **Markdown** 输出交付报告。

## Comments

### 交付记录（Wave 7 P0 现网阻断修复与主页投放资格接入）

- **变更文件清单**：
  - 源码与契约配置：
    - `extension/meta-session-transport.mjs`（`readReceiverPermissions` `AGENCY` 缺 `owning_business` 放行并保留冲突/非 `GRANTED`/横幅 fail-closed；`listPixels` 保留 `ownerBmId`、`ownerBmName`、`pixelSourceEdge`、`permittedTasks`）
    - `extension/features/asset-list.mjs`（`assetRow` 透传像素白名单字段）
    - `extension/features/pixel-workbench.mjs`（`creatorBmId`/`creatorBmName` 兜底 `ownerBm*`；新增并导出 `reverifySelectedPixels`）
    - `extension/features/pixel-management.mjs`（导出 `openAssignDrawer`；`INELIGIBLE_PIXELS` 展示被阻断像素明细与 `#pixel-assign-reverify` 复核按钮）
    - `extension/session-provider.mjs`（`detectAuthPageIssue` 识别 `/security/twofactor/reauth/` 为 `SECURITY_CHALLENGE`）
    - `extension/contract-adapter.mjs`（`listBmPeopleAndInvites` 支持 `graphql` 首页直出并兼容 `ssr-preload`；`readPageAdsEligibility` 纳入 `sessionOperations` 与 `PAGE_SESSION_OPERATIONS`）
    - `extension/config/session-contracts.json`（`listBmPeopleAndInvites` 升级为 `graphql`；新增 `readPageAdsEligibility`）
    - `extension/transports/bm-session-transport.mjs`（`orderBy: null`、支持 `graphql` 首页直出 + 续页翻页、`normalizeBmPersonEdge` 兼容 GraphQL 节点字段）
    - `extension/transports/page-session-transport.mjs`（`handleResolvePageTargetUser` 仅在 `activeProfileId === profileId` 时传 `av`；`handleListPages` 改查 `promotion_eligible,promotion_ineligible_reason,can_post,is_permanently_closed`；实现 `handleReadPageAdsEligibility`）
    - `extension/features/page-workbench.mjs`（`updatePages` 首屏直出后异步非阻塞回填权威 `advertising_restriction_info`，保留负面基础事实不被覆盖）
    - `extension/features/page-management.mjs`（`openAuthDrawer` 拆分 `reviewErrorMessage` 不吞错、`dataset.tone='error'`、`scrollIntoView` 与按钮文案恢复；扩展 `unpublished` / `no-ad-permission` 徽章与 `title` 提示）
    - `extension/features/page-management.contracts.json`、`extension/features/page-fixtures.mjs`（补充 `readPageAdsEligibility` 夹具）
    - `docs/HANDOFF-V2-ARCHITECTURE.md`（同步 §1.4 契约计数与说明）
  - 测试：
    - `tests/wave7-p0-live-fixes.test.mjs`（新增 4 项修复全量正反例回归测试）
    - `tests/meta-session-transport.test.mjs`、`tests/bm-live-unlock-contracts.test.mjs`、`tests/bm-transport-and-queue.test.mjs`、`tests/wave6-code-review-fixes.test.mjs`、`tests/page-live-unlock-contracts.test.mjs`、`tests/page-transport-and-crypto.test.mjs`、`tests/page-workbench.test.mjs`（同步既有断言）
- **门禁实测**：`node scripts/check.mjs --unit-only` 退出码 `0`（5 类静态门禁 `findings: 0`；全量单元测试 `451` 项通过、`fail 0`、`skip 0`、`cancelled 0`）。
