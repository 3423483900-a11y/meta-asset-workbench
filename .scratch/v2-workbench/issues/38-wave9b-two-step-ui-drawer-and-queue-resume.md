# 38 Wave 9B 插件内 6 位验证码抽屉、错 3 次熔断与自动原样重试续跑闭环

Status: done
Blocked by: 37

## 背景与上游依据

- 本票承接 [Ticket #37](37-wave9b-two-step-verification-transport-and-adr.md) 交付的 `extension/transports/two-step-verification.mjs`、4 项外置 GraphQL 契约与 `WorkbenchSession` 精准解闸能力，打通 **1.0 核心目标**：在插件工作台内部完成 **6 位安全验证码（`EMAIL` 主渠道 + `WHATSAPP`/`SMS` 多方式切换 + 前向兼容 `TOTP`）验证、错 3 次锁死降级、验过自动原样重试被拦项并继续剩余批次**，覆盖个人公共主页批量授权（`page_auth`）与 BM 增加主页（`bm_add_page`）。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [ADR-0007（Wave 9B 修订）](../../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md)。

---

## 实施范围

### 板块 A：队列安全原样重试原语（`extension/batch-queue.mjs`）

1. `applyResult` 的 `global-error` 分支：若 `result.retryableChallenge === true`，在 `item` 上记录 `item.retryableChallenge = true`（仅当业务写明确由 `2136001` 在空载荷下拦下时才设置；网络中断、超时或 `RESULT_UNKNOWN` 绝不设置）。
2. `invoke` 将 `{ batchId: batch.id }` 作为第 4 参数传给 `submit`（完全向后兼容既有 3 参回调）。
3. 新增队列方法 `requeueChallengeItemAndResume(id, itemKey)`：
   - 严格前置校验：`owned && !closed && !sourceRestriction && !waitingForPlatform() && !(stopObserver?.sync() || platformStops?.current()) && batch?.status === 'paused'`；
   - 仅当目标 `item` 满足 `item.status === 'unknown' && item.retryableChallenge === true` 时：将仅该项重置为 `item.status = 'queued'`、`item.reason = '安全验证已通过，正在原样重试…'`，清除 `item.retryableChallenge` / `item.sentAt` / `item.checkedAt`，恢复 `batch.status = 'running'`、清空 `batch.platformPaused` / `batch.reason` / `batch.retryAt`，令本次验后即时原样重试立即可调度（`batch.nextAt = 0; nextAt = Math.min(nextAt, clock.now())`），保存并调用 `schedule()`；
   - 该项执行完成后，`dispatch` 仍按原 `nextDelayMs()` 强制施加 `5–12s` 随机间隔后再执行余项；若无匹配 `retryableChallenge` 项则安全回退到 `resume(id)`。

---

### 板块 B：新建深 UI 模块 `extension/ui/verification-drawer.mjs` 与样式 `extension/ui/flows.css`

1. 纯 DOM `el()` 构造，零 `innerHTML`，深炭灰黑白极简风格对齐 `shell.css` / `flows.css`。
2. 导出 `createVerificationDrawer({ document, now, setIntervalImpl, clearIntervalImpl, onVerified, onLockedOrFallback, onClose })`：
   - `<dialog id="two-step-verification-dialog" class="flow-drawer verification-drawer" aria-label="安全验证">`：
   - **加载态**：调用 `adapter.execute('readTwoStepChallenge', { challengeId }, context, { signal })`。
   - **默认支持验证码渠道（如 `EMAIL`）**：
     - 展示渠道名称、脱敏联系点（如 `{masked_email}`）、提示文案；
     - 若 `requiresSendCode === true` 且尚未对本 `challengeId` 自动发过码，自动触发一次 `sendTwoStepCode`（防止重复开窗重复发码）并启动 `cooldown_seconds` 倒计时按钮（「重新发送（Xs）」→「重新发送验证码」）；
     - 若 `canTryAnotherWay === true`，显示「切换其他验证方式」次按钮。
   - **默认非验证码渠道（如 `PASSKEY`）**：
     - 若 `canTryAnotherWay === true`：自动调用 `listTwoStepMethods` 渲染可选方式列表（仅开放白名单且未禁用的 `EMAIL`/`WHATSAPP`/`SMS`/`TOTP`，将 `PASSKEY` 等非码方式置灰标注「扩展暂不支持」），用户选定某验证码渠道后触发发码并进入 6 位码输入态；
     - 若 `canTryAnotherWay === false`、`listTwoStepMethods` 返回 `PICKER_UNAVAILABLE` 或无可用验证码渠道：进入 **原生页安全降级态**，清晰说明原因并提供白名单 `https://` 外链锚点（`https://www.facebook.com/settings?tab=profile_access` 或 BM 原生链接，遵循 `noopener noreferrer`）。
   - **6 位数字验证码输入与提交**：
     - `#two-step-code-input`（`type="text"`, `inputmode="numeric"`, `autocomplete="one-time-code"`, `maxlength="6"`），仅保留数字，满 6 位启用「确认验证」按钮；
     - 点击提交后立刻清空 DOM 输入值（防止明文驻留 DOM），调用 `validateTwoStepCode`；
     - `INVALID_CODE`：展示剩余次数提示（`验证码无效，还可重试 2 次` / `1 次`）并聚焦输入框；
     - `CHALLENGE_LOCKED`（错满 3 次）/ `CHALLENGE_EXPIRED` / `AUTH_EXPIRED` / `RESULT_UNKNOWN`：立即锁定并切入原生页降级态，触发 `onLockedOrFallback(challengeInfo)`；
     - `isCodeValid === true`：清理倒计时定时器、关闭弹窗、调用 `onVerified(challengeInfo)`。

---

### 板块 C：`ops-drawer.mjs`、`page-workbench.mjs`、`bm-workbench.mjs` 与 `workbench.mjs` 联动

1. **`extension/ui/ops-drawer.mjs`**：
   - `createOpsQueueAggregator` 新增纯内存 `activeChallenges = new Map()`（提供 `setActiveChallenge(batchId, info)`、`getActiveChallenge(batchId)`、`clearActiveChallenge(batchId)`，随 `setScope` / `clearRegistry` 自动清空，零持久化）；
   - `renderBatchCard` 在 `batch.status === 'paused'` 且存在未过期活跃挑战时，渲染主按钮 **`输入验证码验证`**（`data-action="verify-two-step"`），点击调用 `onOpenVerification(challengeInfo)`；同时仍保留「继续」「回查结果」「放弃未执行项」和原生页链接兜底；
   - 保持提示文案包含 `2136001` 与原生链接（兼容既有 QA 断言），并补充提示「可直接在下方点击「输入验证码验证」完成校验后自动续跑」。
2. **`extension/features/page-workbench.mjs`**：
   - **内存密码生命周期保活**：在 `queue.subscribe` 清理 `ephemeralPasswords` 时，除 `queued` / `in-flight` 外，若批次处于 `paused` 且存在 `row.status === 'unknown' && row.retryableChallenge === true`，**保留该批次的 `authSessionId` 内存密码**（直到批次进入 `finished` / `abandoned`、挑战锁死/失效或会话结束才彻底清除），杜绝 1 项批次命中 `2136001` 后密码被误删；
   - **验后原样直发 `invitePagePersonalAdmin`**：当 `invitePagePersonalAdmin` 命中 `SECURITY_CHALLENGE` 且携带 `res.challenge?.challengeId` 时：
     - 记录 `pendingVerifiedPageKey = pageKey`（仅当该次 `2136001` 的 `onVerified` 回调触发时才将其恢复给 `activeReauthedPageKey`，以便原样重发 `invitePagePersonalAdmin` 而无需重复 `switchPageProfile` + `reauthPagePassword`；任何其他暂停/关闭/切页/锁死均清空）；
     - 向 `opsQueue.setActiveChallenge(batchId, { ...res.challenge, batchId, itemKey: item.itemKey, stage: 'submit', nativeUrl: PAGE_NATIVE_SETTINGS_URL, adapter: scope.adapter, context: execCtx, onVerified: ... })` 登记并自动打开 `openVerificationDrawer`；
     - 返回 `{ kind: 'global-error', reason: PAGE_SECURITY_CHALLENGE_MSG, retryAt: res.retryAt, retryableChallenge: res.challenge.serverConfirmedNotApplied === true }`；
   - 当 `reauthPagePassword` / `switchPageProfile`（`beforeSubmit` 阶段）命中 `SECURITY_CHALLENGE` 且携带 `res.challenge?.challengeId` 时，同样登记活跃挑战，`onVerified` 回调调用 `queue.resume(batchId)` 续跑；
   - 验后重试完成且整批进入 `finished` 时，Wave 9A 已有的终态逻辑自动触发切回个人主号；
   - `observedQueue` 透传 `requeueChallengeItemAndResume`。
3. **`extension/features/bm-workbench.mjs`**：
   - 在 `ensureAddPageQueue` 的 `submit` 中，当 `claimBmPage` / `requestBmPageAccess` 命中 `SECURITY_CHALLENGE` 且携带 `res.challenge?.challengeId` 时，登记活跃挑战到 `opsQueue.setActiveChallenge(batchId, { ... })`（`nativeUrl: bmPagesNativeSettingsUrl(execCtx.bmId)`），`onVerified` 调用 `queue.requeueChallengeItemAndResume(batchId, item.itemKey)`，并返回 `{ kind: 'global-error', reason: ..., retryAt: res.retryAt, retryableChallenge: res.challenge.serverConfirmedNotApplied === true }`。
4. **`extension/workbench.mjs`**：
   - 实例化 `verificationDrawer = createVerificationDrawer({ document })`，将 `onOpenVerification: info => verificationDrawer.open(info)` 传给 `createOpsDrawer`，并将 `openVerificationDrawer: info => verificationDrawer.open(info)` 透传至 `feature.mount(props)`；在 `verify()` 重新核验或 `sessionLife.abort()` 时自动关闭并重置 `verificationDrawer`。

---

### 板块 D：Fixture 扩展、单元测试与隔离 Chrome QA 闭环

1. **`extension/environment.mjs`、`extension/features/page-fixtures.mjs` 与 `extension/features/bm-fixtures.mjs`**：
   - `extension/environment.mjs` 的 `fixtureTransport` 将 `{ twoStepFixtureStore }` 作为第 3 参数透传给 `handler(input, context, { twoStepFixtureStore })`（向后兼容），确保 feature fixture 登记的挑战与 `environment.mjs` 中的 4 项验证 handlers 共享同一份 `twoStepFixtureStore` 实例；
   - 保持既有 `88902` (`challenge.user`) 与 `61500002005` 的无内存挑战暂停/关窗重开降级语义 100% 兼容；
   - 新增可验证测试样本：`verify.email.user` (`88905`，单 `EMAIL` 6 位码，正确码 `123456`)、`verify.picker.user` (`88906`，`PASSKEY` 默认 + `canTryAnotherWay: true` → Picker 切 `WHATSAPP`/`SMS`/`EMAIL`)、`verify.passkey.user` (`88907`，纯 `PASSKEY` `canTryAnotherWay: false` 降级原生页)，以及 BM 侧 `61500002006`（`EMAIL` 6 位码验证后重试认领成功）；
   - 在 `twoStepFixtureStore`（或 `page-fixtures.mjs` / `bm-fixtures.mjs`）记录已通过验证的挑战/目标（随 `resetPageFixtureState()` / `resetBmFixtureState()` / `twoStepFixtureStore.reset()` 清理），确保验过原样重试时直接放行成功而不再重复抛 `2136001` 形成死循环。
2. **新增单元测试 `tests/wave9b-two-step-ui-and-resume.test.mjs`**：
   - 覆盖 `verification-drawer.mjs` 全状态机（单邮箱自动发码+倒计时、Passkey 默认自动切 Picker 选码、Picker 漂移降级、纯 Passkey 降级、错 1/2 次清空提示、错 3 次锁死降级、正确码提交零密码重输原样重试续跑、1 项批次 `ephemeralPasswords` 保活与终态销毁、BM 增加主页验后重试、零明文验证码落盘）。
3. **扩展隔离 Chrome QA**：
   - `qa/chrome-page.mjs`：新增场景触发 `EMAIL` 与多方式 Picker 6 位验证码校验 → 错 1 次提示剩余 2 次 → 正确码通关自动原样重试完成授权 → 零明文验证码/密码落盘 → 自动切回个人主号；
   - `qa/chrome-bm-add-page.mjs`：新增场景触发 `61500002006` 6 位码校验 → 验过自动重试完成认领回查。
4. **全量验收门禁**：
   - `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
   - `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`（`BypassSandbox: true`）
   - 退出码必须为 `0`（5 类静态 `findings: 0` + 全量单测 `fail 0 / skip 0 / cancelled 0` + `9/9` Chrome QA 全绿且 `HTTP(S) 请求 0，脚本错误 0`）。

---

## 交付与输出要求

- 严禁修改高敏写队列 `5–12s` 间隔、`≤ 15` 上限及任何广告账户写逻辑；
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节下（禁止重复 `## Comments` 标题）；
- **对话结果以 Markdown 的形式产出**。

## Comments

### 交付摘要（2026-12-04）

1. **变更文件清单**：
   - 队列安全重试原语：[extension/batch-queue.mjs](../../../extension/batch-queue.mjs)（`applyResult` 记录 `retryableChallenge`、`beforeSubmit`/`invoke` 透传 `{ batchId }`、新增 `requeueChallengeItemAndResume(id, itemKey)` 并保留余项 `5–12s` 随机间隔）。
   - 独立深 UI 模块：[extension/ui/verification-drawer.mjs](../../../extension/ui/verification-drawer.mjs)、[extension/ui/flows.css](../../../extension/ui/flows.css)（纯 DOM `el()` 零 `innerHTML`、支持 `EMAIL` 自动发码与冷却倒计时、`PASSKEY` 默认自动拉取 `listTwoStepMethods` 切换至 `WHATSAPP`/`SMS`/`EMAIL`、非码渠道/`PICKER_UNAVAILABLE` 一律 fail-closed 降级 Meta 原生白名单链接、6 位纯数字提交即清空 DOM、错满 3 次锁死降级）。
   - 工作台联动：[extension/ui/ops-drawer.mjs](../../../extension/ui/ops-drawer.mjs)、[extension/features/page-workbench.mjs](../../../extension/features/page-workbench.mjs)、[extension/features/bm-workbench.mjs](../../../extension/features/bm-workbench.mjs)、[extension/workbench.mjs](../../../extension/workbench.mjs)（`ops-drawer` 纯内存维护 `activeChallenges` 与「输入验证码验证」主按钮；`page-workbench` 按 `sessionSignal` 共享 `ephemeralPasswords` 并在 `2136001` 暂停期间保活、验后经 `pendingVerifiedPageKey` 直发 `invitePagePersonalAdmin` 并于终态自动切回个人主号；`bm-workbench` 的 `bm_add_page` 命中 `2136001` 登记活跃挑战并验后 `requeueChallengeItemAndResume`）。
   - Fixture 衔接与防死循环：[extension/environment.mjs](../../../extension/environment.mjs)、[extension/transports/two-step-verification.mjs](../../../extension/transports/two-step-verification.mjs)、[extension/features/page-fixtures.mjs](../../../extension/features/page-fixtures.mjs)、[extension/features/bm-fixtures.mjs](../../../extension/features/bm-fixtures.mjs)（`fixtureTransport` 透传 `{ twoStepFixtureStore }`；`page-fixtures` 新增 `88905`/`88906`/`88907`；因既有 `bm-fixtures` 已使用 `61500002006` 承载 `RESULT_UNKNOWN` 与 `61500002007` 承载 `LEGACY_PAGE`，为保持既有样本与单测兼容，BM 侧新增 `61500002008` 作为 `EMAIL` 6 位码认领测试样本，并在 `twoStepFixtureStore` 登记已验证目标防死循环）。
   - 单测与隔离 Chrome QA：[tests/wave9b-two-step-ui-and-resume.test.mjs](../../../tests/wave9b-two-step-ui-and-resume.test.mjs)、[tests/bm-add-page-workbench.test.mjs](../../../tests/bm-add-page-workbench.test.mjs)、[qa/chrome-page.mjs](../../../qa/chrome-page.mjs)、[qa/chrome-bm-add-page.mjs](../../../qa/chrome-bm-add-page.mjs)。

2. **门禁实测结果**：
   - `node scripts/check.mjs --unit-only`：退出码 `0`（5 类静态门禁 `findings: 0`，全量单元测试 `495/495` 通过、`fail 0 / skip 0 / cancelled 0`）。
   - `node scripts/check.mjs`（`BypassSandbox: true`）：退出码 `0`（5 类静态门禁 `findings: 0` + `495/495` 单元测试 + `9/9` Chrome 隔离 QA 全绿，均观测到 `HTTP(S) 请求 0，脚本错误 0`，总耗时 `107787 ms`）。
