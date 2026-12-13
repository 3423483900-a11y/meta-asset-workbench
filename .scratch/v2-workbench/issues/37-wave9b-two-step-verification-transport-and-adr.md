# 37 Wave 9B 插件内 6 位安全验证码传输底座、纯内存 Vault、会话解闸与 ADR-0007 修订

Status: done
Blocked by: 36

## 背景与上游依据

- 本票基于两项上游输入：
  1. 用户需求纠偏确认：授权主页不会出现 TOTP 认证器验证，最直接触发的是**邮箱 6 位验证码（`EMAIL`）及其他验证码方式（`WHATSAPP` / `SMS`）**；支持多方式切换，错 3 次硬熔断；
  2. [Stage 1 + Stage 1b 联合脱敏抓包归档](../wave9b-2fa-capture-stage1b.md) 与 [BM 增加主页契约实测](../../bm-add-page/contracts.md)：证实 `2136001`（`SECURED_ACTION`）全流程为 **100% 纯标准 `RelayModern` GraphQL（零 Bloks）**，且个人公共主页批量授权（`www.facebook.com/api/graphql/`）与 BM 增加主页（`business.facebook.com/api/graphql/`）**共用同一套 4 项验证契约**。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [ADR-0004](../../../docs/adr/0004-browser-session-transport.md) · [ADR-0007](../../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md)。

---

## 实施范围

### 板块 A：正式修订 `docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md`

保留历史决策正文，在文件末尾新增 **「2026-12 Wave 9B 修订：受控人工 6 位验证码校验例外边界」** 章节，精准确立以下规则：

1. **遇闸即停基线不变**：检测到 `2136001` / `SECURITY_CHALLENGE` 时仍**立即触发账号级全局熔断**暂停同 FB 账号下的全部待发批次；仅允许白名单 4 项验证契约在持有有效纯内存 `challengeId` 时执行，且绝不绕过 `AUTH_EXPIRED`、`LOGIN_REQUIRED`、`RATE_LIMITED`、`IDENTITY_UNVERIFIED`。
2. **仅限人工手填 6 位数字验证码**：开放 `EMAIL` 主渠道、`WHATSAPP` / `SMS` 多方式切换及前向兼容 `TOTP`/`AUTHENTICATOR`/`AUTH_APP`；严禁自动读取邮箱、短信、剪贴板或 TOTP 密钥；验证码明文与 `encrypted_context` 严禁写入 `localStorage`、`chrome.storage`、批次记录、审计流水、错误文案或诊断摘要。
3. **非码渠道一律 fail-closed 降级至 Meta 原生页**：`PASSKEY`（WebAuthn `rp.id: "accounts.meta.com"` 跨源不可代签）、App/设备审批、未知渠道、`TwoStepVerificationChallengePickerDialogQuery` 漂移失败、无可用验证码渠道、CAPTCHA 及 Checkpoint（如 `190/459`）。
4. **错 3 次硬熔断**：单次挑战累计输错 3 次立即销毁内存挑战、锁死状态并降级 Meta 原生页。
5. **验过严格放行**：仅当 `useTwoFactorLoginValidateCodeMutation` 明确返回 `is_code_valid === true` 时才清除同账号的 `SECURITY_CHALLENGE` 停止键，且仅在服务端已明确返回空业务载荷（未生效写入）时允许原样重试被拦项；余项继续维持 `5–12s` 随机间隔与 `≤ 15` 单批上限。
6. **契约外置纪律**：4 项 GraphQL `doc_id` 全部外置登记至 `extension/config/session-contracts.json`，所有 `.mjs` 源码（含注释）严禁出现硬编码 `doc_id`。

---

### 板块 B：外置 4 项契约与双向校验同步

1. **`extension/config/session-contracts.json`**：
   - `reads` 新增：
     - `readTwoStepChallenge`：`{ "channel": "browser-session", "operation": "readTwoStepChallenge", "apiVersion": "v18.0", "method": "GET", "strategy": "graphql", "path": [], "graphql": { "friendlyName": "TwoStepVerificationRootQuery", "docId": "26677319665197312" } }`
     - `listTwoStepMethods`：`{ "channel": "browser-session", "operation": "listTwoStepMethods", "apiVersion": "v18.0", "method": "GET", "strategy": "graphql", "path": [], "graphql": { "friendlyName": "TwoStepVerificationChallengePickerDialogQuery", "docId": "29241240255499179" } }`
   - `writes` 新增：
     - `sendTwoStepCode`：`{ "channel": "browser-session", "operation": "sendTwoStepCode", "apiVersion": "v18.0", "method": "POST", "strategy": "graphql", "path": [], "graphql": { "friendlyName": "useTwoStepVerificationSendCodeMutation", "docId": "27297512486584094" } }`
     - `validateTwoStepCode`：`{ "channel": "browser-session", "operation": "validateTwoStepCode", "apiVersion": "v18.0", "method": "POST", "strategy": "graphql", "path": [], "graphql": { "friendlyName": "useTwoFactorLoginValidateCodeMutation", "docId": "29046425138349150" } }`
2. **`extension/contract-adapter.mjs`**：
   - 将上述 4 项加入 `sessionOperations`；
   - 导出 `TWO_STEP_SESSION_OPERATIONS = new Set(['readTwoStepChallenge', 'listTwoStepMethods', 'sendTwoStepCode', 'validateTwoStepCode'])`；
   - 在 `supportedSession` 中校验这 4 项必须满足 `strategy === 'graphql'`、`path.length === 0` 且 `validGraphqlRef(contract.graphql)`（拒绝退役或非纯数字 `docId`）。
3. **`extension/config/fixture.json`**：
   - 在 `reads` 中单点注册 `readTwoStepChallenge: {}`、`listTwoStepMethods: {}`，在 `writes` 中单点注册 `sendTwoStepCode: {}`、`validateTwoStepCode: {}`（禁止在 `page-management.contracts.json` 与 `bm-management.contracts.json` 重复声明）。

---

### 板块 C：新建深模块 `extension/transports/two-step-verification.mjs`

将全部 `2136001` 协议解析、纯内存 Vault 与 GraphQL 传输收拢至独立深模块 `extension/transports/two-step-verification.mjs`（避免膨胀 `page-session-transport.mjs` / `bm-session-transport.mjs`）：

1. **导出常量**：
   - `TWO_STEP_CODE_METHODS = Object.freeze(new Set(['EMAIL', 'WHATSAPP', 'SMS', 'TOTP', 'AUTHENTICATOR', 'AUTH_APP']))`
   - `TWO_STEP_SENDABLE_METHODS = Object.freeze(new Set(['EMAIL', 'WHATSAPP', 'SMS']))`
   - `TWO_STEP_MAX_ATTEMPTS = 3`
   - `TWO_STEP_CHALLENGE_TTL_MS = 5 * 60 * 1000`
2. **导出 `extractTwoStepChallengePayload(error, body)`**：
   - 从 `error.description`（对象或 JSON 字符串）、`error.description_raw`、`error.error_data`、`error.extensions` 或响应体中安全提取 `{ encryptedContext, sensitiveAction, challengeAccountId }`；仅当 `encryptedContext` 为非空字符串时返回，否则返回 `null`。
3. **导出 `createTwoStepChallengeVault({ now = Date.now, ttlMs = TWO_STEP_CHALLENGE_TTL_MS, maxAttempts = TWO_STEP_MAX_ATTEMPTS } = {})`**：
   - 纯内存 `Map`（零持久化）；
   - `registerChallenge({ accountId, revision, scopeId, origin, actorId, bmId, encryptedContext, sensitiveAction, serverConfirmedNotApplied })`：生成 UUID `challengeId`，仅返回非敏感元数据 `{ challengeId, scopeId, sensitiveAction, expiresAt, serverConfirmedNotApplied: Boolean(serverConfirmedNotApplied) }`（绝不返回 `encryptedContext`）；
   - `getChallenge(challengeId, { accountId, revision, scopeId })`：严格校检未过期、未锁定、`accountId` 与 `revision` 匹配（`scopeId` 可选校验）；
   - `purgeForAccount(accountId)`、`purgeStale(currentRevision)`；
   - `recordFailedAttempt(challengeId)`：累计错误次数，第 3 次将 `locked = true`、覆写 `encryptedContext = null` 并从 Map 删除；
   - `consumeChallenge(challengeId)`：成功校验后立即覆写 `encryptedContext = null` 并删除。
4. **导出 `createTwoStepVerificationTransport({ sessionProvider, challengeVault, fetchImpl = globalThis.fetch, now = Date.now } = {})`**：
   - 根据 Vault 记录中的 `origin` 自动路由请求地址与令牌：
     - `'www'`：`https://www.facebook.com/api/graphql/`、`__comet_req = '15'`、`av = record.actorId || activeProfileId || accountId`；
     - `'biz'`：`https://business.facebook.com/api/graphql/`、`__comet_req = '11'`、`__bid = record.bmId`、`av = accountId`；
     - 每次请求前后均校验 `signal?.aborted`、`currentUserId === context.accountId === record.accountId`、`sessionRevision === record.revision`、`beforeSend`。
   - `readTwoStepChallenge`：调用 `TwoStepVerificationRootQuery`（`{ doesRequireTwoFacData: true, encryptedContext, isLoginChallenges: false, isPreAuthentication: false }`），解析 `xfb_two_factor_login_default_method.method`、`xfb_two_step_verification_can_try_another_way`、`xfb_two_step_verification_send_rate_limit_cooldown.rate_limits`，返回脱敏结构 `{ challengeId, defaultMethod: { method, maskedContactPoint, heading, subheading, pickerHeading, pickerSubheading, supported, requiresSendCode, cooldownSeconds }, canTryAnotherWay, cooldownsByMethod, remainingAttempts, maxAttempts: 3, expiresAt }`（严禁返回 `encryptedContext`、`public_key` 或原始 `passkey_options`）。
   - `listTwoStepMethods`：调用 `TwoStepVerificationChallengePickerDialogQuery`（`{ encryptedContext }`），解析 `xfb_two_factor_login_methods.methods[]` 与 `xfb_two_step_verification_challenge_contact_points.contact_points[]`，标记 `supported` / `requiresSendCode` / `isDisabled` / `cooldownSeconds` 并返回 `{ challengeId, methods, supportedMethods }`；若接口报错、被拒或结构异常（如 Meta 再次轮换 `doc_id`），安全返回 `{ ok: false, code: 'PICKER_UNAVAILABLE', message: '无法读取其他验证方式（接口可能已更新），请前往 Meta 原生页面完成验证' }`。
   - `sendTwoStepCode`：仅允许 `TWO_STEP_SENDABLE_METHODS`（`EMAIL` / `WHATSAPP` / `SMS`），执行本地冷却保护（未到期返回 `COOLDOWN_ACTIVE` + `retryAt`），调用 `useTwoStepVerificationSendCodeMutation`（`{ encryptedContext, challenge, maskedContactPoint }`），仅当 `data.xfb_two_step_verification_send_notification?.is_success === true` 时更新冷却并返回 `{ ok: true, data: { sent: true, challenge, maskedContactPoint, cooldownSeconds, nextSendAt } }`；否则 fail-closed 返回 `SEND_CODE_FAILED`。
   - `validateTwoStepCode`：严格校验 6 位纯数字（`/^\d{6}$/`，格式不符返回 `INVALID_INPUT` 且不消耗错误次数），校验 `method` 在 `TWO_STEP_CODE_METHODS` 内；发送 `useTwoFactorLoginValidateCodeMutation`（`variables: { code: { sensitive_string_value: cleanCode }, method, flow: 'SECURED_ACTION', encryptedContext, maskedContactPoint: maskedContactPoint ?? null, next_uri: null, shared_prefs_data: null, trust_this_device: null, logging_data: null }`）；严禁在任何日志/错误文案/诊断中回显 `cleanCode` 或 `encryptedContext`：
     - `is_code_valid === true`：立即 `consumeChallenge(challengeId)` 并返回 `{ ok: true, data: { isCodeValid: true, method, challengeId } }`；
     - `is_code_valid === false`（或明确验证码错误码）：调用 `recordFailedAttempt(challengeId)`，未满 3 次返回 `{ ok: false, code: 'INVALID_CODE', attemptsUsed, maxAttempts: 3, remainingAttempts, locked: false, message: '验证码无效，还可重试 X 次' }`；第 3 次返回 `{ ok: false, code: 'CHALLENGE_LOCKED', attemptsUsed: 3, maxAttempts: 3, remainingAttempts: 0, locked: true, message: '验证码连续错误 3 次，已锁定本次验证，请前往 Meta 原生页面完成验证后恢复' }`；
     - `is_code_valid` 缺失或非布尔值：fail-closed 返回 `RESULT_UNKNOWN`。
5. **导出共享测试夹具管理器 `createTwoStepFixtureStore()`**：
   - 纯内存管理 fixture 挑战（供 `environment.mjs`、`page-fixtures.mjs`、`bm-fixtures.mjs` 共用），支持单 `EMAIL`、`PASSKEY`+`WHATSAPP`/`SMS`/`EMAIL`、纯 `PASSKEY` 降级、`PICKER_UNAVAILABLE`、冷却倒计时、错 3 次锁死、正确码 `123456` 通关。

---

### 板块 D：`page-session-transport.mjs`、`bm-session-transport.mjs`、`environment.mjs` 与 `session.mjs` 集成

1. **`extension/transports/page-session-transport.mjs` 与 `extension/transports/bm-session-transport.mjs`**：
   - 工厂函数增加可选参数 `{ challengeVault = null }`（默认 `null`，兼容既有直接单测）；
   - 在 `readMetaJsonResponse` 中，当 `priorityError` 归类为 `SECURITY_CHALLENGE`（`code === 2136001` 或 `hasReauthChallenge`）且 `challengeVault` 存在、且 `extractTwoStepChallengePayload(priorityError, body)` 提取到非空 `encryptedContext` 时：
     - 判断 `serverConfirmedNotApplied`（如 `body?.data == null` 或写操作对应 `body.data` 顶层字段全为 `null`/`undefined`）；
     - 登记至 `challengeVault.registerChallenge(...)`；
     - 仅将脱敏元数据 `challenge: { challengeId, scopeId, sensitiveAction, expiresAt, serverConfirmedNotApplied }` 挂在返回的 `SECURITY_CHALLENGE` 失败对象上；严禁将 `encryptedContext` 写入 `message`、`diagnostic` 或 `challenge`；
   - `findNestedReauthError` 命中嵌套 `2136001` 时保留 `description` / `encrypted_context` 供提取，提取后绝不外泄。
2. **`extension/environment.mjs`**：
   - `createEnvironment` 实例化共享 `twoStepVault` 与 `twoStepTransport`，注入 `bmSessionTransport` 与 `pageSessionTransport`，并在 `sessionAdapter.transport` 中按 `TWO_STEP_SESSION_OPERATIONS.has(request.operation)` 派发至 `twoStepTransport`；
   - 在 `fixtureTransport` 的 `handlers` 中注册共享的 4 项 two-step fixture handlers（挂接共享 `twoStepFixtureStore` 供 feature fixture 写入场景）。
3. **`extension/session.mjs`**：
   - 从 `contract-adapter.mjs` 导入 `TWO_STEP_SESSION_OPERATIONS`；
   - 新增辅助函数判定操作级阻断：常规操作行为 100% 不变；对 `TWO_STEP_SESSION_OPERATIONS` 中的 4 项操作，仅放行 `.verification` 中 `code === 'SECURITY_CHALLENGE'` 的停止记录，仍严格阻断 `unverified`、`.wait`（`RATE_LIMITED`）、`AUTH_EXPIRED`、`LOGIN_REQUIRED`、`AUTH_MISSING`、`IDENTITY_UNVERIFIED`（同步应用于 `availability` 与 `execute` 含 `beforeSend`）；
   - 新增私有方法 `_clearSecurityChallengeStops(mode, accountId)`：仅当 `operation === 'validateTwoStepCode'` 且 `opResult.ok === true && opResult.data?.isCodeValid === true`（且 `!interrupted && !superseded && revision === this.revision`）时调用，精准删除该 `(mode, accountId)` 下 `code === 'SECURITY_CHALLENGE'` 的 `.verification` 停止键（`__ACCOUNT_GLOBAL__`、`PERSONAL`、`ACCOUNT`、主 `bmId` 及 `businesses[]` 各 `bmId`），绝不删除其他错误码或 `.wait` 限流键，且绝不修改 `this.revision` 或 `this.context`。

---

### 板块 E：文档同步、红线单测升级与专项单测

1. 更新 `docs/HANDOFF-V2-ARCHITECTURE.md`：同步 4 项验证契约与 `extension/transports/two-step-verification.mjs` 模块索引。
2. 更新既有旧红线单测：
   - `tests/bm-add-page-transport.test.mjs`（L83–93）：按修订后的 `ADR-0007` 校验仅登记受控 4 项验证码契约（仍严禁 Passkey 断言/CAPTCHA/Checkpoint 契约，且持续断言零 `encrypted_context` 外泄）；
   - `tests/page-live-unlock-contracts.test.mjs`（L197–208）：持续断言所有 `.mjs` 源码（含 `contract-adapter.mjs`、`page-session-transport.mjs`、`page-workbench.mjs`、`two-step-verification.mjs`）零硬编码任何 2FA `doc_id`，并核验 `session-contracts.json` 合法登记这 4 项。
3. 新增 `tests/wave9b-two-step-transport.test.mjs`：完整覆盖 `extractTwoStepChallengePayload`、纯内存 Vault（TTL/跨账号/跨 `revision`/消费擦除/错 3 次锁死/零外泄）、`readTwoStepChallenge`、`listTwoStepMethods`（含 `PICKER_UNAVAILABLE` 降级）、`sendTwoStepCode`（含冷却拦截与 `PASSKEY` 拒绝）、`validateTwoStepCode`（格式拦截/1-2-3 次计数/锁死/放行/缺字段 fail-closed/零明文）、以及 `page-session-transport` + `bm-session-transport` + `WorkbenchSession` 端到端解闸与原样重试。
4. 门禁验收：
   - `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
   - `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`（`BypassSandbox: true`）
   - 退出码必须为 `0`（5 类静态 `findings: 0` + 全量单测 `fail 0 / skip 0 / cancelled 0` + `9/9` Chrome QA 全绿）。

---

## 已知陷阱与防呆提示

1. **`scanHardcodedDocIds` 扫描 `.mjs` 全部行（含注释）**：严禁在任何 `.mjs` 文件（包括注释）中写出 `26677319665197312`、`29241240255499179`、`27297512486584094`、`29046425138349150`。
2. **`sessionProvider.invalidate()` 不递增 `sessionRevision`**：`2136001` 触发 `onAuthFailure()` 后 Vault 绑定的 `revision` 依然有效，后续验证请求会自动重新拉取新鲜 `fb_dtsg` / `lsd`。
3. **`fixture.json` 单点注册**：`environment.mjs` 禁止多个 feature `.contracts.json` 重复声明同名操作，4 项验证操作的 fixture 契约只允许登记在 `extension/config/fixture.json` 中。
4. **`encrypted_context` 零外泄红线**：`tests/bm-add-page-transport.test.mjs` 与 `tests/page-live-unlock-contracts.test.mjs` 断言失败响应与诊断中绝不含 `encrypted_context` 原文，因此外传 `challenge` 只允许包含 opaque `challengeId` 等脱敏元数据。

## 交付与输出要求

- 严禁修改高敏写队列 `5–12s` 间隔、`≤ 15` 上限及任何广告账户写逻辑；
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节下（禁止重复 `## Comments` 标题）；
- **对话结果以 Markdown 的形式产出**。

## Comments

### 交付记录（Wave 9B 插件内 6 位安全验证码传输底座、纯内存 Vault、会话解闸与 ADR-0007 修订）

- **变更文件清单**：
  - `docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md`：保留原正文，末尾新增「2026-12 Wave 9B 修订：受控人工 6 位验证码校验例外边界」。
  - `extension/config/session-contracts.json`：登记 `readTwoStepChallenge`、`listTwoStepMethods`（reads）与 `sendTwoStepCode`、`validateTwoStepCode`（writes）4 项契约。
  - `extension/contract-adapter.mjs`：将 4 项验证操作加入 `sessionOperations`，导出 `TWO_STEP_SESSION_OPERATIONS` 并在 `supportedSession()` 中强制校验 `strategy === 'graphql'`、`path.length === 0` 及合法 `docId`。
  - `extension/config/fixture.json`：单点登记 4 项验证操作的 fixture 声明。
  - `extension/transports/two-step-verification.mjs`（新建）：实现 `extractTwoStepChallengePayload`、`createTwoStepChallengeVault`（纯内存 TTL/错 3 次锁死/消费擦除/零外泄）、`createTwoStepVerificationTransport`（`www`/`biz` 双端自动路由、多方式降级 `PICKER_UNAVAILABLE`、发码冷却、6 位数字校验与错 3 次硬熔断）与共享 `createTwoStepFixtureStore`。
  - `extension/transports/page-session-transport.mjs` & `extension/transports/bm-session-transport.mjs`：新增可选 `challengeVault` 参数，在 `2136001` `SECURITY_CHALLENGE` 时登记纯内存挑战并挂载脱敏 `challenge` 元数据（`190/459` 不进 Vault，零 `encrypted_context` 外泄）。
  - `extension/environment.mjs`：接入共享 `twoStepVault`、`twoStepTransport` 与 `twoStepFixtureStore`，按 `TWO_STEP_SESSION_OPERATIONS` 派发。
  - `extension/session.mjs`：仅对 `TWO_STEP_SESSION_OPERATIONS` 放行 `code === 'SECURITY_CHALLENGE'` 的 `.verification` 停止记录（严格保留 `.wait` 限流与 `AUTH_EXPIRED`/`LOGIN_REQUIRED`/`IDENTITY_UNVERIFIED` 阻断），并在 `validateTwoStepCode` 返回 `isCodeValid === true` 后精准清除同账号 `SECURITY_CHALLENGE` 停止键。
  - `docs/HANDOFF-V2-ARCHITECTURE.md`：同步 4 项验证契约、`two-step-verification.mjs` 模块索引与单测清单。
  - `tests/bm-add-page-transport.test.mjs`、`tests/page-live-unlock-contracts.test.mjs`、`tests/wave9b-two-step-transport.test.mjs`（新建）：升级旧红线断言并新增 5 组专项端到端测试。
- **门禁实测摘要**：
  - 轻量门禁 `node scripts/check.mjs --unit-only`：退出码 `0`（总耗时 `1955 ms`，失败项 `0`），5 类静态门禁 `findings: 0`，全量单元测试 `490/490` 通过（`fail 0 / skip 0 / cancelled 0`）。
  - 全量门禁 `node scripts/check.mjs`（`BypassSandbox: true`）：退出码 `0`（总耗时 `88039 ms`，失败项 `0`），5 类静态门禁 `findings: 0`（`342 ms`），全量单元测试 `PASS`（`1372 ms`），`9/9` Chrome 隔离 QA 全部 `PASS` 且均输出 `HTTP(S) 请求 0，脚本错误 0`。
