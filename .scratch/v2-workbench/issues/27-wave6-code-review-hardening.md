# 27 Wave 6 双轴代码审校硬缺陷修复与现网边界加固

Status: ready-for-agent
Blocked by: 26

## 背景与上游依据

- 本票源自 Wave 6（`#23`–`#26`）全部契约解锁完成后的独立双轴 `/code-review`（Standards + Spec），聚焦实网高风险边界缺陷（7 项必修）；结构性大文件拆分（`>1,500` 行重构、`session-base.mjs` 去重、`supportedSession` 声明式化）按既定节奏顺延至 V2 实资产终验后的 `/improve-codebase-architecture`。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md)（§3.2、§4.3、§4.4）· [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [ADR-0007](../../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) · [23](23-unlock-bm-people-paging-invite-and-cancel.md) · [25](25-unlock-bm-remaining-writes.md) · [26](26-unlock-page-writes.md)

## 实施范围

### 1. 门禁先于令牌拉取 + 异步拉取后二次门禁

- `extension/transports/page-session-transport.mjs` `callWwwGraphql`（L609–L628）：
  - 将 `verifyScopeAndGate()` 移至 `getDtsgTokens()` / `getWebSession()` 之前，杜绝错作用域、切号或平台暂停态下仍外发刷新请求；
  - 在 `getDtsgTokens` / `getWebSession` 异步返回后再次校验 `verifyScopeAndGate()`（确保 `signal?.aborted`、换号或平台熔断均零外发）。
- `extension/transports/bm-session-transport.mjs` `callBizGraphql`（L911–L914）：
  - 改为「先 `verifyScopeAndGate()` → 再 `getDtsgParams(bmId, signal)` → 再二次 `verifyScopeAndGate()`」。
- `extension/transports/bm-session-transport.mjs` `handleAcceptBmInvitation`（`strategy === 'form'`，L1686–L1729）：
  - 回退调用 `await getDtsgParams(null, signal)` 后，在 `fetchImpl` 发出 `POST` 前必须再执行一次 `verifyScopeAndGate()`，防止换号竞态导致旧 `__user` 配新令牌。

### 2. 只读前置查询传 `GET` 语义，杜绝零写入误判 `RESULT_UNKNOWN`

- `extension/transports/bm-session-transport.mjs` `handleRemoveBmMember`（L2057–L2078）：调用 `GetBusinessSensitiveActionEnumQuery` 时传入 `contract: { ...contract, method: 'GET' }`；
- `extension/transports/page-session-transport.mjs` `handleReauthPagePassword`（L1210–L1223）：调用 `ProfilePlusReauthPasswordStepQuery` 时传入 `contract: { ...contract, method: 'GET' }`；
- 确保两处只读预审/步查询遇到 HTTP 500 或响应解析异常时返回 `READ_FAILED`（零写入已发生），不再被误判为 `RESULT_UNKNOWN`；`2136001` / `190` / `401` / `429` 仍照常触发全局熔断。

### 3. `getActiveProfileId()` 在 `c_user` 缺失时必须返回 `null`

- `extension/session-provider.mjs`（L217）：将 `if (!profileId || (accountId && profileId === accountId)) return null;` 修正为 `if (!accountId || !profileId || profileId === accountId) return null;`。

### 4. 收紧 `extractInvitationSsrContext` 锚定与 `extractInvitationViewerId` fail-closed

- `extension/transports/bm-session-transport.mjs`（L430–L515）：
  - `findInvitationProps` 禁止单凭 `businessID` 在整个 `<script>` 根节点盲搜命中前序无关模块：必须要求对象同时具备邀请专有特征（如 `businessID` 与至少一项 `inviteID` / `inviteJoinID` / `joinID` / `inviteeEmail` / `requestStatus` 共存，或仅从 `BusinessInvitationPageView` 锚点邻近的配对对象中提取）；
  - `extractInvitationViewerId` 改用 `readBalancedJsonObject` 解析 `CurrentUserInitialData`（兼容嵌套 `{}`）；若页面中已存在 `CurrentUserInitialData` 但其 `USER_ID` / `ACCOUNT_ID` 均为 `"0"` 或缺失，直接返回 `null`（**严禁**回退全局正则扫描整页 HTML 造成 fail-open）。

### 5. `listBmPeopleAndInvites` 续页 `catch` 不得吞掉 `AbortError`

- `extension/transports/bm-session-transport.mjs`（L1207–L1212）：在续页 `catch` 中优先检查 `if (signal?.aborted || revision() !== bound.revision) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');`，避免中止或切号被静默吞成 `{ ok: true, complete: false }`。

### 6. `bm_connect` 回查在邀请已消耗（`INVALID`）时先查 `listBusinesses` 再判失败

- `extension/features/bm-workbench.mjs` `ensureConnectQueue.check`（L1118–L1145）：
  - 即使 `readBmInvitation` 返回 `EXPIRED` / `INVALID` / `REVOKED` / `ALREADY_ACCEPTED`，只要响应带回有效 `businessId`，须先记录 `targetBusinessId` 并执行 `listBusinesses({ bmIds: [targetBusinessId] })` 核验；
  - 若已在当前账号 BM 列表中命中 `targetBusinessId`，判定 `{ kind: 'success', reason: '已加入（BM ...）', checked: true }`（修复「接受成功但回执断连 → 回查邀请已消耗 → 误标失败」场景）；
  - 仅在 `listBusinesses` 完整确认未加入时才按该终止态返回 `item-error`（若 `readBmInvitation` 无 `businessId`，再直接返回 `item-error`）。

### 7. 补齐主页取消邀请五项互证 + 数字错误判断对齐 + 清理过时文案

- `extension/features/page-workbench.mjs` `cancelPendingPageInvite`（L1737–L1795）：在执行 `switchPageProfile` / `cancelPageAdminInvite` 前，当 `scope.context.mode === 'live'` 或同时提供 `profileId` 与 `pageInternalId` 时调用 `verifyPageIdentity(resolved, scope.context)` 强校验双轨五项互证（不通过立即返回失败且零外发）；
- `extension/transports/page-session-transport.mjs` `handleCancelPageAdminInvite`（L1409–L1441）：若传入 `pageInternalId`，补充 `assertFiveWayAssetIdentity` 校验；同时将 `readMetaJsonResponse`（L479）的数字错误判定收紧为 `typeof err === 'number' && Number.isSafeInteger(err)`（与 `bm-session-transport.mjs` 一致）；
- `extension/features/bm-workbench.mjs`（L1877）：更新过时的「完全访问权限（ADMIN）待补全 10 个 task_id 后解锁」提示为 ``当前邀请契约缺少所选角色（${role}）的 task_id 配置，已保守阻断``。

### 8. 新增回归单测文件 `tests/wave6-code-review-fixes.test.mjs`

- 按 `/tdd` 红绿重构完整覆盖上述 7 项修复的正反用例：
  1. 错作用域 / 切号 / 熔断下 `callWwwGraphql` & `callBizGraphql` 零 `getDtsgTokens` / `getDtsgParams` 外发 + `acceptBmInvitation` 换号竞态拦截；
  2. 两处只读前置查询（`GetBusinessSensitiveActionEnumQuery`、`ProfilePlusReauthPasswordStepQuery`）HTTP 500 返 `READ_FAILED` 而非 `RESULT_UNKNOWN`；
  3. `getActiveProfileId()` 在 `c_user` 缺失时返 `null`；
  4. `extractInvitationSsrContext` 前序含 `businessID` 无关模块不误命中 & `CurrentUserInitialData` 全 `"0"` 不越界扫描；
  5. `listBmPeopleAndInvites` 续页 `AbortError` 返 `IDENTITY_UNVERIFIED`；
  6. `bm_connect` 回查 `INVALID` + `businessId` 在 `listBusinesses` 命中时判成功、未命中时判失败；
  7. `cancelPendingPageInvite` / `handleCancelPageAdminInvite` 双轨五项互证拦截与非安全整数数字错误不误判。

## 兼容性与安全红线

- 严禁修改 `extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs`、`qa/chrome-*.mjs` 及任何 UI 布局；
- `extension/**/*.mjs` 零硬编码 `doc_id`；零登记 `TwoStepVerificationRootQuery`（`26677319665197312`）；
- 本票不做大文件拆模块重构（顺延至实资产终验后 `/improve-codebase-architecture`）。

## 验收标准与门禁命令

- 本票不改 UI 布局与 Chrome QA 夹具流程，按快速迭代纪律执行轻量门禁（标准沙盒即可）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`：5 类静态门禁 `findings: 0`、全量单元测试 `fail 0` / `skip 0` / `cancelled 0`。
- 交付时将变更清单与实测摘要追加至本票末尾的评论章节，并以结构化 Markdown 输出交付报告。

## Comments

### 2026-12-02 实施与门禁验收摘要

- **变更文件清单**：
  - `extension/transports/page-session-transport.mjs`（`callWwwGraphql` 前置与二次 `verifyScopeAndGate`、`handleReauthPagePassword` 前置查询传 `method: 'GET'`、`readMetaJsonResponse` 收紧 `Number.isSafeInteger(err)`、`handleCancelPageAdminInvite` 补充五项互证）
  - `extension/transports/bm-session-transport.mjs`（`callBizGraphql` 与 `handleAcceptBmInvitation` 补充前置与二次 `verifyScopeAndGate`、`handleRemoveBmMember` 前置查询传 `method: 'GET'`、收紧 `findInvitationProps`/`findAnchoredInvitationProps`/`extractInvitationViewerId` 锚定与全 `"0"` fail-closed、`handleListBmPeopleAndInvites` 续页 `catch` 传播 `AbortError`/切号为 `IDENTITY_UNVERIFIED`）
  - `extension/session-provider.mjs`（`getActiveProfileId()` 在 `c_user` 缺失时返回 `null`）
  - `extension/features/bm-workbench.mjs`（`ensureConnectQueue.check` 遇 `EXPIRED`/`INVALID`/`REVOKED`/`ALREADY_ACCEPTED` 且带有效 `businessId` 时先查 `listBusinesses` 核验；清理过时 `ADMIN` 提示文案）
  - `extension/features/page-workbench.mjs`（`cancelPendingPageInvite` 补充 `verifyPageIdentity` 双轨五项互证）
  - `tests/wave6-code-review-fixes.test.mjs`（新增 7 组回归单测，完整覆盖全部 7 项加固正反用例）
- **红线核对**：
  - 未做大文件拆模块重构；未修改 `extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs`、`qa/chrome-*.mjs` 及任何 UI 布局；
  - `extension/**/*.mjs` 零硬编码 `doc_id`；零登记/调用 `TwoStepVerificationRootQuery`（`26677319665197312`）。
- **门禁实测**：`node scripts/check.mjs --unit-only` 退出码 `0`（5 类静态门禁 `findings: 0`，全量单元测试 `447` 项 `pass 447` / `fail 0` / `skip 0` / `cancelled 0`）。
