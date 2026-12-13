# 25 解锁 BM 剩余 4 项真实契约（readBmInvitation / acceptBmInvitation / removeBmMember / removeBmAdAccount）

Status: ready-for-agent
Blocked by: 23, 24

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（用户故事 9、11、12、§4.1、§4.3、§4.7）
- 现网抓包契约：[BM 剩余写契约实测](../../bm-management/bm-remaining-writes-contract.md)（§1–§4，双实例 CDP 9222/9223 严格串行实测并已通过 5 类静态门禁）
- 规范与交接：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [V2 架构索引](../../../docs/HANDOFF-V2-ARCHITECTURE.md)

## 实施范围

### 1. 双向同步 `extension/contract-adapter.mjs` 与 `extension/config/session-contracts.json`

- 在 `extension/contract-adapter.mjs`：
  - `sessionOperations` 补入 `'readBmInvitation'`、`'acceptBmInvitation'`、`'removeBmMember'`、`'removeBmAdAccount'`（至此全部 12 项 `BM_SESSION_OPERATIONS` 全部解锁）；
  - `supportedSession()` 的 `strategy` 白名单补入 `'form'`（`['graph', 'graphql', 'b-graph', 'local', 'ssr-preload', 'form']`）；
  - 抽出/新增 `validSurfaceParams(surfaceParams)` 并在 `supportedSession()` 补充 4 项严格契约校验：
    - `readBmInvitation`：`strategy === 'ssr-preload'` 且 `path.join('/') === 'invitation'`；
    - `acceptBmInvitation`：`strategy === 'form'`、`path.join('/') === 'business/invitation/login'`，且 `constants.receiveMarketingMessages` 为 `'false'` 或 `'true'`；
    - `removeBmMember`：`strategy === 'graphql'`、`path.length === 0`、`validGraphqlRef(contract.graphql)`、`validGraphqlRef(contract.graphqlQueries?.sensitiveActionReview)`、`validSurfaceParams(contract.constants?.surfaceParams)`；
    - `removeBmAdAccount`：`strategy === 'graphql'`、`path.length === 0`、`validGraphqlRef(contract.graphql)`。
- 在 `extension/config/session-contracts.json`（全部 `channel: "browser-session"`、`apiVersion: "v16.0"`，零硬编码 `doc_id`）：
  - `reads.readBmInvitation`：`method: "GET"`, `strategy: "ssr-preload"`, `path: ["invitation"]`；
  - `writes.acceptBmInvitation`：`method: "POST"`, `strategy: "form"`, `path: ["business", "invitation", "login"]`, `constants: { receiveMarketingMessages: "false" }`；
  - `writes.removeBmMember`：`method: "POST"`, `strategy: "graphql"`, `path: []`, `graphql: { friendlyName: "BizKitSettingsRemoveBusinessUserMutation", docId: "23932916982960697" }`, `graphqlQueries: { sensitiveActionReview: { friendlyName: "GetBusinessSensitiveActionEnumQuery", docId: "9664231750291365" } }`, `constants: { surfaceParams: { entry_point: "BIZWEB_SETTINGS_PEOPLE_TAB", flow_source: "BIZ_WEB", tab: "BUSINESS_USERS" } }`；
  - `writes.removeBmAdAccount`：`method: "POST"`, `strategy: "graphql"`, `path: []`, `graphql: { friendlyName: "BizKitSettingsRemoveAdAccountMutation", docId: "24277713691817857" }`。

### 2. 升级 `extension/transports/bm-session-transport.mjs`

- **经典异步 JSON 错误归一化（`readMetaJsonResponse`）**：兼容 Meta 传统异步响应中数字类型的 `body.error`（如 `{"__ar":1,"error":1357004,...}`），在构建 `rawErrors` 时将 `typeof err === 'number'` 归一化为 `{ code: err }`，确保 `classifyMetaError` 能正确识别 `2136001` / `190` / 限流与错误码。
- **新增导出 `extractInvitationSsrContext(html)` 与 `splitInvitationFullName(userName, overrides)`**：
  - `extractInvitationSsrContext(html)` 从 `GET /invitation/` BigPipe HTML 提取 `BusinessInvitationPageView` 29 字段 SSR `props`（`businessID`、`businessName`、`inviteID`、`inviteeEmail`、`inviteJoinID`、`joinID`、`requestStatus`、`token`、`userName`、`shouldShowEmailVerificationModal`），提取 `CurrentUserInitialData` 中的 `USER_ID` / `ACCOUNT_ID` 作为 `viewerId`（忽略 `"0"`），并调用 `extractDtsgTokens(html)` 提取 `fbDtsg`、`lsd`、`jazoest`、`hs`、`rev`、`spinR`、`spinB`、`spinT`。
  - `splitInvitationFullName(userName, { firstName, lastName })`：显式传入非空 `firstName` & `lastName` 优先；否则对 `userName` 按空白切分（首段为 `firstName`、其余拼为 `lastName`），无空白且长度 `>= 2` 时取首字为 `lastName`、余下为 `firstName`；单字或空串返回 `null`（fail-closed）。
- **升级 `handleReadBmInvitation`**：
  - 若响应重定向至 `/business/loginpage/`（`pathname` 匹配 `/^\/business\/loginpage(?:\/|$)/i`），调用 `onAuthFailure?.()` 并返回 `LOGIN_REQUIRED`（提示先在 Meta 商务管理平台点击「用 Facebook 继续」建立会话）；
  - 若解析到 `BusinessInvitationPageView` SSR `props`：
    - 严格校验 `isNumericId(viewerId)`（缺失返 `IDENTITY_UNVERIFIED`）且 `viewerId === gate.accountId`（不符返 `IDENTITY_MISMATCH`）；
    - 严格校验 `isNumericId(props.businessID)`、非空 `props.inviteID` 与非空 `inviteJoinId = cleanString(props.inviteJoinID) || cleanString(props.joinID)`（缺失返 `READ_FAILED`）；
    - 若 `cleanString(props.token)` 存在且不等于入参 `token`，返 `READ_FAILED`；
    - 若 `props.shouldShowEmailVerificationModal === true`，返 `ITEM_FAILED`（提示该邀请要求先在原生页验证公司邮箱）；
    - 若 `props.requestStatus !== 1`，按无效/已消耗邀请处理（`status: 'INVALID'`），禁止盲目提交；
    - 仅在传输层进程内存 `Map` 中按 `${gate.accountId}:${tokenFingerprint}` 暂存短期会话上下文 `{ dtsg, businessId, inviteJoinId, inviteeEmail, userName, revision: bound.revision, expiresAt }`（严禁持久化、严禁透出 `fbDtsg`/`lsd`/`token` 至返回值或诊断），返回 `{ identityMatched: true, identityVerificationMode: 'ssr-viewer-session', accountId: gate.accountId, viewerId, invitedUserId: null, businessId, businessName, inviteId, inviteeEmail, inviteJoinId, userName, requestStatus: 1, status: 'PENDING', passthrough }`；
  - 若未命中 `BusinessInvitationPageView` SSR 结构（如既有合成 JSON 单测），完整保留原 `extractInvitationEvidence(text)` 强校验 `invitedUserId === gate.accountId` 路径，确保零回归。
- **升级 `handleAcceptBmInvitation`**：
  - 新增 `contract.strategy === 'form'` 真机路径（保留 `strategy === 'b-graph'` 兼容既有单测）：
    - 通过 `verifyScopeAndGate` 校验账号作用域，消费并清理上述内存 `Map` 中对应邀请上下文（`finally` 中保证删除）；
    - 反 CSRF 令牌优先取刚缓存的邀请页 `dtsg`，缺失时回退 `getDtsgParams(null, signal)`，缺 `fbDtsg` 或 `lsd` 返 `AUTH_EXPIRED`；
    - 严格组装表单字段：`first_name`、`last_name`（经 `splitInvitationFullName`，无效返 `INVALID_INPUT`）、`invitation_token`（`inviteToken`）、`receive_marketing_messages`（严格取 `contract.constants.receiveMarketingMessages` 字面量 `"false"`/`"true"`，绝不发 `"0"`/`"1"`/`"on"`）、`user_preferred_business_email`（校验 `EMAIL_RE`，无效返 `INVALID_INPUT`）、`join_id`（严格取 `cached.inviteJoinId || input.inviteJoinId || input.invite_join_id`，**严禁**误用 URL `join_id`，缺失返 `INVALID_INPUT`）、`mma_qpl_join_id`（独立生成 UUID 且确保 `!== join_id`）、`__user`（`gate.accountId`）、`__a`（`'1'`）、`__req`、`dpr`（`'2'`）、可选 `__hs`/`__rev`/`__spin_r`/`__spin_b`/`__spin_t`、`fb_dtsg`、`jazoest`（`computeJazoest(dtsg.fbDtsg)`）、`lsd`；
    - **严禁**携带 Comet GraphQL 专用键（`av`、`__aaid`、`__bid`、`__csr`、`__sjsp`、`__comet_req`、`__crn`）；
    - `POST https://business.facebook.com/business/invitation/login/`，头带 `Content-Type: application/x-www-form-urlencoded;charset=UTF-8` 与 `X-FB-LSD: dtsg.lsd`，`credentials: 'include'`、`redirect: 'error'`；
    - 经 `readMetaJsonResponse` 解析 `for (;;);` 异步信封，严格校验 `res.data?.__ar === 1 && isPlainObject(res.data?.payload) && !res.data.error && !res.data.errorSummary && !res.data.errorDescription && !res.data.payload?.error`，成立返回 `{ ok: true, data: { outcome: 'accepted', acknowledged: true, businessId: targetBusinessId } }`，否则 fail-closed 返回 `RESULT_UNKNOWN`。
- **升级 `handleRemoveBmMember`**：
  - `strategy === 'graphql'` 路径：
    - 校验 `isNumericId(memberId)` 及 `contract.constants?.surfaceParams` 有效；
    - 若配置了 `contract.graphqlQueries?.sensitiveActionReview`，先调用 `callBizGraphql` 执行预审 `GetBusinessSensitiveActionEnumQuery`（`reviewParams: { action_type: 'BUSINESS_REMOVE_USER', business_id: bmId, remove_user_params: { target_user_id: memberId } }, roleRequestId: '', isNotAddAdmin: true`），严格校验 `data.xfb_business_sensitive_action_review.review_process === 'NONE'`，否则零写入阻断（不触发删除 mutation）；
    - 调用 `callBizGraphql` 执行 `BizKitSettingsRemoveBusinessUserMutation`，发送扁平 3 键 `variables: { businessID: bmId, businessUserID: memberId, surfaceParams: { ...contract.constants.surfaceParams } }`（无 `input` 包装）；
    - 严格校验 `cleanString(res.data?.data?.business_settings_remove_business_user?.removed_business_user_id) === memberId` 才返回 `{ ok: true, data: { bmId, memberId, removed: true } }`，缺失或错配一律 fail-closed 返回 `RESULT_UNKNOWN`（保留 `graph` 路径向后兼容）。
- **升级 `handleRemoveBmAdAccount`**：
  - `strategy === 'graphql'` 路径：
    - 发送扁平 2 键 `variables: { adAccountID: adAccountId, businessID: bmId }`（`adAccountID` 为纯数字不带 `act_` 前缀，无 `input` 包装）；
    - **双 ID 语义红线**：`removed_admarket_id` 为 14 位 UI 资产节点编号，与 16 位入参 `adAccountID` 数值不同；严格校验 `isNumericId(cleanString(res.data?.data?.business_settings_remove_ad_account?.removed_admarket_id))` 才返回 `{ ok: true, data: { bmId, adAccountId, removedAdmarketId, removed: true } }`，**严禁**做 `removed_admarket_id === adAccountID` 等值断言，缺失或非数字一律 fail-closed 返回 `RESULT_UNKNOWN`（保留 `graph` 路径向后兼容）。

### 3. 同步 `extension/features/bm-workbench.mjs`

- `ensureConnectQueue.submit`：
  - 兼容 `readData.identityVerificationMode === 'ssr-viewer-session'`（强校验 `readData.identityMatched === true && readData.viewerId === execCtx.accountId && numericId(readData.businessId)`）与既有 `invitedUserId === execCtx.accountId` 模式，二者均 fail-closed；
  - 调用 `acceptBmInvitation` 时将 `readData` 中的 `businessId`、`inviteJoinId`、`inviteeEmail`、`userName` 透传给传输层（仅走运行时入参，绝不落盘到批次记录）；
- `ensureRemoveMemberQueue.check` 与 `ensureRemoveAdAccountQueue.check`：若回查仍见目标记录，保持 `unknown` 状态并在提示中注明 Meta 服务端存在约 7–8 秒刷新延迟、可稍后点击「回查」确认。

### 4. 更新交接索引与补齐单元测试

- 更新 `docs/HANDOFF-V2-ARCHITECTURE.md` §1.4：已验活契约计数更新为 **19 读 + 10 写**（标注 12 项 BM 域操作已全部真机解锁，当前仅余 5 项主页个人批量授权写契约待验活）。
- 同步 `tests/bm-transport-and-queue.test.mjs` 对已验活契约与 `removeBmMember` 合成测试的断言；在 `tests/bm-live-unlock-contracts.test.mjs` 新增完整单测，覆盖：
  1. `session-contracts.json` 与 `contract-adapter.mjs` 4 项新契约双向同步与非法配置拦截；
  2. `readBmInvitation` BigPipe SSR 29 字段解析、`/business/loginpage/` 重定向拦截 `LOGIN_REQUIRED`、`viewerId` 错配拦截 `IDENTITY_MISMATCH`、`shouldShowEmailVerificationModal` 与非 `1` `requestStatus` 阻断；
  3. `acceptBmInvitation` 表单 27 键 / 禁 Comet 键校验、`receive_marketing_messages === "false"`、`join_id === inviteJoinID !== URL.join_id`、独立 `mma_qpl_join_id`、`for (;;);{"__ar":1,"payload":{}}` 判成功与数字 `error` / 非 `__ar:1` fail-closed；
  4. `removeBmMember` 敏感动作预审（`NONE` 放行 vs 非 `NONE` 零写入阻断）、扁平 3 键 `variables` 与 `removed_business_user_id === memberId` 校验；
  5. `removeBmAdAccount` 扁平 2 键纯数字 `adAccountID`（无 `act_`）与 14 位 `removed_admarket_id` 非等值强数字校验及缺失 `RESULT_UNKNOWN`；
  6. 工作台 `bm_connect` 端到端 SSR-viewer-session 流程（`readBmInvitation` → `acceptBmInvitation` → `listBusinesses` 回查 + 令牌零落盘与终态清除）。
- **兼容性红线**：严禁修改 `extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs`；`extension/**/*.mjs` 零硬编码 `doc_id`。

## 验收标准与门禁命令

- 本票不改 UI 布局与 Chrome QA 夹具流程，按快速迭代纪律执行轻量门禁（标准沙盒即可）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`：5 类静态门禁 `findings: 0`、全量单元测试 `fail 0` / `skip 0` / `cancelled 0`。
- 交付时将变更清单与实测摘要追加至本票末尾的 `## Comments` 章节，并以结构化 Markdown 输出交付报告。

## Comments

### 交付验收记录（2026-12-02）

- **变更文件清单**：
  - `extension/contract-adapter.mjs`：`sessionOperations` 补入全部 4 项 BM 操作，`supportedSession()` 新增 `'form'` 策略与 `validSurfaceParams()`，并对 `readBmInvitation` / `acceptBmInvitation` / `removeBmMember` / `removeBmAdAccount` 实施严格契约校验。
  - `extension/config/session-contracts.json`：登记 `reads.readBmInvitation` 与 `writes.acceptBmInvitation`、`writes.removeBmMember`、`writes.removeBmAdAccount`（全部 `channel: "browser-session"`、`apiVersion: "v16.0"`）。
  - `extension/transports/bm-session-transport.mjs`：新增导出 `extractInvitationSsrContext` 与 `splitInvitationFullName`；`readMetaJsonResponse` 兼容数字类型 `body.error`；升级 `handleReadBmInvitation`（BigPipe SSR 29 字段解析、`/business/loginpage/` `LOGIN_REQUIRED`、`viewerId` 强校验、进程内存短期缓存与旧 JSON 路径向后兼容）、`handleAcceptBmInvitation`（`strategy === 'form'` 表单 POST、禁 Comet 键、`join_id === inviteJoinID !== URL.join_id`、`for (;;);{"__ar":1,"payload":{}}` 判成功与 `finally` 清缓存）、`handleRemoveBmMember`（`GetBusinessSensitiveActionEnumQuery` `NONE` 预审放行 + 扁平 3 键 mutation + `removed_business_user_id === memberId`）及 `handleRemoveBmAdAccount`（扁平 2 键纯数字 `adAccountID` + 14 位 `removed_admarket_id` 非等值强数字校验）。
  - `extension/features/bm-workbench.mjs`：`ensureConnectQueue.submit` 兼容 `ssr-viewer-session` 与既有 `invitedUserId` 校验并在运行时透传 `businessId`/`inviteJoinId`/`inviteeEmail`/`userName`（零落盘）；`ensureRemoveMemberQueue.check` 与 `ensureRemoveAdAccountQueue.check` 在回查仍见目标时保留 `unknown` 并提示服务端约 7–8 秒刷新延迟。
  - `docs/HANDOFF-V2-ARCHITECTURE.md`：更新 §1.4 已验活契约计数为 **19 项读操作 + 10 项写操作**（12 项 `BM_SESSION_OPERATIONS` 全部解锁）。
  - `tests/bm-transport-and-queue.test.mjs` & `tests/bm-live-unlock-contracts.test.mjs`：同步已解锁契约与合成测试，并新增 6 组完整单测覆盖上述全部契约、安全边界与端到端流程。
- **兼容性红线核对**：
  - `extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs` 均未修改。
  - `extension/**/*.mjs` 零硬编码 `doc_id`（静态门禁 `findings: 0`）。
- **门禁实测结果**（`node scripts/check.mjs --unit-only`）：
  - 静态门禁（5 项）：`doc_id 零硬编码扫描`、`契约漂移扫描`、`脱敏泄漏扫描`、`Chrome QA 注册一致性扫描`、`任务票 Comments 完整性扫描` 全部 `PASS`（`findings: 0`）。
  - 全量单元测试：432 tests，`pass 432` / `fail 0` / `skip 0` / `cancelled 0`，总耗时退出码 `0`。
