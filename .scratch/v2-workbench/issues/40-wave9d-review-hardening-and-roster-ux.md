# 40 Wave 9D 双轴审校硬缺陷加固、免重切直发与主页管理员列表视角自愈

Status: done
Blocked by: 39

## 背景与上游依据

- 本票打包两项上游输入，作为 **1.0 正式封版前终极收口票**：
  1. [Wave 9C 1.0 真机全链路终验 PASS 归档](../wave9c-live-e2e-pass.md)：Step 0–9 核心闭环已实机 PASS，暴露 2 项非阻断体验/性能发现（Step 8 冗余切号重验、Step 10 个人主号态读取「管理员列表」失败）；
  2. **Wave 9（`#36`–`#39`）双轴 `/code-review`（Standards + Spec）结论**：收敛全部真实安全/逻辑硬缺陷（注：`CODING_STANDARDS.md §1.3` 超 1,500 行大模块拆分继续留待 1.0 封版后由 `/improve-codebase-architecture` 专项处理，本票严禁无关架构大重构）。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [ADR-0007（Wave 9B 修订）](../../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) · [ADR-0008](../../../docs/adr/0008-local-password-envelope-and-controlled-remember-exception.md)。

---

## 实施范围（8 项加固 + 1 项回归测试与全量门禁）

1. **修复账号级 `AUTH_EXPIRED`/`LOGIN_REQUIRED` 被局部 `SECURITY_CHALLENGE` 掩盖（`extension/session.mjs:311-317, 421-427, 479-485`）**
   - 抽取实例方法 `_resolveVerificationStop(localScope, accountScope, operation)`：先分别对 `this.stops.get(localScope + '.verification')` 和 `this.stops.get(accountScope + '.verification')` 调用 `this._filterStopForOperation(..., operation)`，再做空值合并（`localFiltered ?? accountFiltered`），绝不在 `_filterStopForOperation` 之前直接用 `??` 短路；
   - 在 `blocked`、`bmBlocked`、`scopeBlocked` 3 处统一调用 `_resolveVerificationStop`，消除 3 处重复并保证当局部 `.verification` 为 `SECURITY_CHALLENGE` 而账号级 `.verification` 为 `AUTH_EXPIRED` / `LOGIN_REQUIRED` 时，白名单 4 项验证操作仍被严格阻断（遵守 `ADR-0007` Wave 9B §1）。

2. **修复 `requeueChallengeItemAndResume` 跳过批次内前置 `unknown` 项回查（`extension/batch-queue.mjs:600-623`）**
   - 在 `requeueChallengeItemAndResume` 重置目标 `target`（`status = 'queued'`、清理 `retryableChallenge`/`sentAt`/`checkedAt`）并 `save(batch)` 之后、调用 `schedule()` 之前，补充与 `resume()` 一致的守卫：`if (batch.items.some(row => row.status === 'unknown')) return verify(id);`；
   - 当被拦项是批次内唯一 `unknown` 项时仍直接走 `schedule()` 立即原样重试；当同批前面还存在其他未核验 `unknown` 项时先执行 `verify(id)` 回查（遵守 `CODING_STANDARDS.md §4.4` 与 `domain.md`）。

3. **彻底根治 Step 8 冗余切号重验、多实例状态隔离与锁死/暂停期临时密码残存（`extension/features/page-workbench.mjs:628-690, 870-936, 1284-1350, 2159-2193`）**
   - 将原模块级 `sessionEphemeralPasswords`（`WeakMap<AbortSignal, Map>`）升级为按 `sessionSignal` 共享的纯内存运行态包 `sessionAuthRuntime`（`ephemeralPasswords: Map`、`lockedChallengeBatchIds: Set`、`activeChallengeBatchIds: Set`、`pendingVerifiedPageKeyByBatch: Map`、`activeReauthedPageKey: string | null`、`switchedToPageProfile: boolean`、`switchedForRoster: boolean`、`restoringPersonalProfile: boolean`、`subscribedQueues: WeakSet`），解决 `hydrateOpsQueues()` 与 `mount()` 双实例共用同一缓存 `queue` 时的状态割裂与重复订阅问题；`sessionSignal` `abort` 时统一清零全部字段与容器；
   - 将全局标量 `pendingVerifiedPageKey` 替换为按 `batchId` 隔离的 `bag.pendingVerifiedPageKeyByBatch`（`Map<batchId, pageKey>`）：
     - `registerPageChallenge`：在 `bag.activeChallengeBatchIds.add(batchId)` 同时，若 `stage === 'submit'` 则 `bag.pendingVerifiedPageKeyByBatch.set(batchId, pageKey)`；
     - `onVerified`：检查 `bag.pendingVerifiedPageKeyByBatch.get(batchId) === pageKey` 为真时写入 `bag.activeReauthedPageKey = pageKey`，随后仅删除该 `batchId` 的 `pendingVerifiedPageKeyByBatch` 与 `activeChallengeBatchIds`；
     - `onLockedOrFallback`：删除该 `batchId` 的 `pendingVerifiedPageKeyByBatch` 与 `activeChallengeBatchIds`，将 `batchId` 加入 `bag.lockedChallengeBatchIds`，清活跃挑战并立即调用 `cleanupEphemeralPasswords(queue.snapshot()?.batches)`；
     - `queue.subscribe`（按 `bag.subscribedQueues` 去重，同一缓存 `queue` 只挂一次生命周期订阅）：遍历各 `batch` 时仅按 `batch.id` 清理 `pendingVerifiedPageKeyByBatch.delete(batch.id)` / `activeChallengeBatchIds.delete(batch.id)`，严禁因历史上已 `finished`/`abandoned` 或其他 `paused` 批次而误清当前活跃 `2136001` 批次的 `pendingVerifiedPageKey`；同时判定 2FA 暂停不再仅靠中文子串，优先结合 `bag.activeChallengeBatchIds.has(batch.id)`、`batch.items.some(row => row.retryableChallenge === true)` 与 `opsQueue?.getActiveChallenge?.(batch.id)`；
   - 加固 `cleanupEphemeralPasswords`（遵守 `ADR-0008 §1` 与 `ADR-0007` Wave 9B §4）：仅当 `batch.status === 'running'` 且存在 `queued`/`in-flight` 项，**或** `batch.status === 'paused'` 且 `!bag.lockedChallengeBatchIds.has(batch.id)` 且（存在 `status === 'unknown' && retryableChallenge === true` 的项 或 `bag.activeChallengeBatchIds.has(batch.id)` 或 `Boolean(opsQueue?.getActiveChallenge?.(batch.id))`）时，才保留该批次项的 `authSessionId`；一旦遭遇错 3 次 `CHALLENGE_LOCKED`、原生降级或非 2FA 暂停（含多项目批次仍有 `queued` 剩余项），必须立即抹除 `ephemeralPasswords` 中的对应明文密码。

4. **修复个人主号态下主页「管理员列表」读取失败与关闭抽屉自动复原视角（`extension/features/page-workbench.mjs:1972-2098, 2159-2193, 2360-2382` & `extension/features/page-management.mjs:131-141`）**
   - 将 `restorePersonalProfileBestEffort` 提升至 `createPageWorkbench` 顶层作用域（不依赖 `ensureAuthQueue()` 是否曾初始化），并在 `queue.subscribe` 触发终态恢复个人号时同步复位 `bag.switchedForRoster = false`；
   - 在 `loadPageAdminRoster` 中：首次调用 `readPageAdminPermissions` 若在 `scope.context.mode === 'live'` 下失败且 `res.code === 'READ_FAILED'`（且 `!res.diagnostic?.stage || ['invalid-response', 'dual-id-missing', 'scope-mismatch'].includes(res.diagnostic.stage)`），同时满足 `numericId(resolved.profileId)`、`scope.adapter.availability?.('switchPageProfile')?.ok` 且当前无运行中的 `page_auth` 批次（`!hasRunningAuthBatch()`）时：
     - 自动调用 `switchPageProfile({ profileId: resolved.profileId, ...(resolved.pageInternalId ? { pageInternalId: resolved.pageInternalId } : {}) })`；
     - 校验 abort / 账号一致 / `switchRes.ok` / `switchRes.data?.switched === true`（不明确时返回 `RESULT_UNKNOWN`）；
     - 清空 `bag.activeReauthedPageKey = null`，标记 `bag.switchedForRoster = true`，然后仅重试 1 次 `readPageAdminPermissions`（并复检 abort 与账号一致）；
     - 首次已成功、处于 `fixture` 模式、遇到 HTTP/鉴权/限流/2FA 停发错误、或有 `page_auth` 正在执行时，绝不额外切号；
   - 在 `cancelPendingPageInvite` 真实模式下成功调用 `switchPageProfile` 后，同样标记 `bag.switchedForRoster = true`（并清空 `bag.activeReauthedPageKey` 与 `bag.pendingVerifiedPageKeyByBatch`）；
   - 在 `createPageWorkbench` 返回对象上新增 `restorePersonalProfileAfterRoster()`：仅当 `bag.switchedForRoster === true`、`!sessionSignal?.aborted`、无 `running` 且无 `SECURITY_CHALLENGE` 暂停中的 `page_auth` 批次时，复位 `bag.switchedForRoster = false`、`bag.activeReauthedPageKey = null` 并 best-effort 调用 `restorePersonalProfileBestEffort()`；
   - 在 `extension/features/page-management.mjs` 的 `openAuthDrawer` `onClose` 中增加 `void model.restorePersonalProfileAfterRoster?.();`（绝不阻塞抽屉关闭）。

5. **修复两步验证死码错误码映射、请求后身份/版本复核与纯内存 Vault 主动清理（`extension/transports/two-step-verification.mjs`、`extension/session-provider.mjs`、`extension/environment.mjs`）**
   - **修复错误码被剥离导致的死代码**（`extension/transports/two-step-verification.mjs:389-397, 868-886`）：提取常量 `TWO_STEP_REJECTED_META_CODES = new Set([1348092, 1348131, 1348029, 1348075])`，在 `parseGraphqlResponse` 中允许 `TWO_STEP_REJECTED_META_CODES.has(code)` 写入白名单 `diagnostic.code`（数值在 `session-diagnostics.mjs` 允许范围内），并在 `handleValidateTwoStepCode` 使用 `TWO_STEP_REJECTED_META_CODES.has(metaCode)` 触发 3 次计数（`INVALID_CODE` / `CHALLENGE_LOCKED`），消除死代码；
   - **补齐请求后身份/版本/`beforeSend` 复核**（`extension/transports/two-step-verification.mjs:587-591`）：在 `callChallengeGraphql` `await fetchImpl(...)` 之后且解析/消费前，补充校验 `signal?.aborted`、`await sessionProvider.getCurrentUserId()`（缺失返 `LOGIN_REQUIRED`，与 `bound.accountId` 不符或 `revision() !== bound.revision` 返 `IDENTITY_UNVERIFIED`）以及 `beforeSend?.({ accountId: postUserId, bmId: record.bmId ?? 'PERSONAL' })`；确保请求在途切号时绝不消费挑战或误放行；
   - **接入 `purgeStale` 与 `purgeForAccount`**：
     - 在 `createTwoStepChallengeVault.registerChallenge` 插入新记录前主动调用 `purgeStale(Number.isSafeInteger(revision) ? revision : undefined)` 清理过期/旧版本 `encryptedContext`；
     - 在 `extension/session-provider.mjs` 的 `createSessionProvider` 增加可选 `onSessionChange` 回调（默认 `null`，完全向后兼容），在 `changeSession()`（`c_user` Cookie 变化或 `getCurrentUserId` 检测到切号）与全量/账号级 `invalidate(userId, bmId)`（`!bmId`）时触发 `onSessionChange?.({ previousAccountId, revision: sessionRevision })`；
     - 在 `extension/environment.mjs` 中将 `twoStepVault` 初始化提前到 `sessionProvider` 之前，把 `onSessionChange` 传入 `createSessionProvider` 以调用 `purgeForAccount` + `purgeStale`，并在 `liveAdapter().execute` 收到 `operation === 'verifyIdentity'` 时调用 `twoStepVault.purgeStale(sessionProvider.getSessionRevision())`（切换回非 session 通道或未登录时也主动清理）。

6. **补齐主页广告资格作用域不符的白名单诊断上报（`extension/transports/page-session-transport.mjs:1058-1059, 1113-1119`）**
   - 在 `handleReadPageAdsEligibility` 将 `userData.id !== gate.accountId` 或 `assetOwnerData.id !== bmId` 推入 `partialFailures` 时，同步调用 `recordDiagnostic({ operation: 'readPageAdsEligibility', stage: 'scope-mismatch', channel: 'browser-session', mode: 'live', errorCode: 'READ_FAILED', ok: false })`（零真实 ID，仅白名单字段，遵守 `CODING_STANDARDS.md §2.3`）。

7. **收紧 `listBmPeopleAndInvites` SSR 预载分支的 `businessId` fail-closed 校验（`extension/transports/bm-session-transport.mjs:1536`）**
   - 将 `if (extracted.businessId && extracted.businessId !== bmId)` 收紧为 `if (!isNumericId(extracted.businessId) || extracted.businessId !== bmId)`，与 GraphQL 首/续页严格 fail-closed 行为对齐；
   - 核对既有测试（`tests/bm-transport-and-queue.test.mjs`、`tests/bm-live-unlock-contracts.test.mjs`、`tests/wave6-code-review-fixes.test.mjs`）中的 SSR 正常样本，若任一既有正例夹具遗漏 `business.id` 则补齐对应的脱敏 `bmId`，并在新测试中覆盖缺失 `businessId` 时 fail-closed 返回 `READ_FAILED`（`stage: 'scope-mismatch'`）。

8. **清理 BM 非挑战队列的冗余 `clearActiveChallenge` 订阅并做抽屉层兜底清理（`extension/features/bm-workbench.mjs:1405-1412, 1620-1627, 1729-1736` & `extension/ui/ops-drawer.mjs`）**
   - 移除 `bm_invite`、`bm_remove_member`、`bm_remove_ad_account` 三个永不产生两步验证挑战的队列上的冗余 `clearActiveChallenge` 订阅（仅保留 `bm_add_page` 挑战清理）；
   - 在 `extension/ui/ops-drawer.mjs` 聚合状态刷新时，若某活跃挑战对应的 `batchId` 已进入 `finished`/`abandoned`，顺手从纯内存 `activeChallenges` 清理（防泄漏兜底）。

9. **专项回归测试与全量门禁**
   - 新建 `tests/wave9d-review-hardening-and-roster-ux.test.mjs`，完整覆盖上述 8 项：
     1. `session.mjs`：局部 `SECURITY_CHALLENGE` + 账号级 `AUTH_EXPIRED`/`LOGIN_REQUIRED` 时，4 项验证操作仍被严格阻断；仅存在 `SECURITY_CHALLENGE` 时放行并在 `isCodeValid: true` 后精准清除；
     2. `batch-queue.mjs`：`requeueChallengeItemAndResume` 在同批存在前置非挑战 `unknown` 项时先走 `verify(id)` 回查，仅目标项为 `unknown` 时直接 `schedule()`；
     3. `page-workbench.mjs`：（a）存在历史 `finished`/`abandoned` 批次及多实例（`hydrateOpsQueues` + `mount`）场景下，新批次命中 `2136001` 验过后 **0 次冗余 `switchPageProfile` 与 0 次冗余 `reauthPagePassword`**，直接重发 `invitePagePersonalAdmin` 并在终态自动切回个人主号；（b）多项目批次在错 3 次 `CHALLENGE_LOCKED` 或非 2FA 暂停时，`ephemeralPasswords` 立即清空；
     4. `page-workbench.mjs` + `page-management.mjs`：`loadPageAdminRoster` 真实模式下个人主号态首次 `READ_FAILED`（`invalid-response` / `scope-mismatch`）时自动 `switchPageProfile` 并重试 1 次成功；存在运行中 `page_auth` 批次时不自动切号；关闭授权抽屉时 `restorePersonalProfileAfterRoster()` 自动切回个人主号（但若存在 2FA 暂停批次则保留主页视角）；
     5. `two-step-verification.mjs` + `session-provider.mjs` + `environment.mjs`：（a）GraphQL 错误返回 `1348092` 等验证码拒码时正确保留 `diagnostic.code` 并递增 3 次计数（第 1–2 次 `INVALID_CODE`，第 3 次 `CHALLENGE_LOCKED`）；（b）请求返回后检测切号/revision 变化/`beforeSend` 拦截时返回 `IDENTITY_UNVERIFIED`/`LOGIN_REQUIRED` 且不消费挑战；（c）`c_user` 切换、`invalidate()`、`verifyIdentity` 与 `registerChallenge` 均触发 `purgeForAccount` / `purgeStale` 清除陈旧 `encryptedContext`；
     6. `page-session-transport.mjs`：`handleReadPageAdsEligibility` 命中用户/BM 作用域不符时写入白名单 `recordDiagnostic`（`stage: 'scope-mismatch'`）；
     7. `bm-session-transport.mjs`：`listBmPeopleAndInvites` SSR 预载缺失 `businessId` 时 fail-closed 返回 `READ_FAILED`；
     8. `bm-workbench.mjs` / `ops-drawer.mjs`：`bm_invite`/`bm_remove_member`/`bm_remove_ad_account` 无冗余订阅，终态批次不残存 `activeChallenges`；
   - 验收门禁：
     - `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`（退出码 `0`）
     - `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`（`BypassSandbox: true`，退出码 `0`，5 类静态 `findings: 0` + 全量单测 `fail 0 / skip 0 / cancelled 0` + `9/9` Chrome 隔离 QA 全绿）。

---

## 安全红线与交付要求

- 严禁在任何 `.mjs` 文件（含注释）中硬编码 `doc_id` 数字常量；严禁将明文验证码、密码或 `encrypted_context` 写入持久化存储、日志或错误文案；严禁修改高敏队列 `5–12s` 间隔、`≤ 15` 上限与任何广告账户写逻辑；严禁修改 `extension/meta-session-transport.mjs`；
- 交付时将变更清单与实测摘要追加至本票末尾唯一 `## Comments` 章节下（禁止重复 `## Comments` 标题）；
- **对话结果以 Markdown 的形式产出**。

---

## Comments

### 2026-12-04 实施完成与门禁实测摘要

#### 变更文件清单
- `extension/session.mjs`：抽取 `_resolveVerificationStop(localScope, accountScope, operation)`，对局部与账号级 `.verification` 分别过滤后再合并，并在 `blocked` / `bmBlocked` / `scopeBlocked` 统一复用，防止局部 `SECURITY_CHALLENGE` 掩盖账号级 `AUTH_EXPIRED` / `LOGIN_REQUIRED`。
- `extension/batch-queue.mjs`：`requeueChallengeItemAndResume(id, itemKey)` 在重置目标项并保存后，若同批仍存在其他 `unknown` 项先走 `verify(id)` 回查，否则直接 `schedule()`。
- `extension/features/page-workbench.mjs`：升级 `sessionEphemeralPasswords` 为按 `sessionSignal` 共享的 `sessionAuthRuntime` 状态包（含 `pendingVerifiedPageKeyByBatch`、`activeChallengeBatchIds`、`switchedForRoster`、`subscribedQueues` 等），按 `batchId` 隔离 `pendingVerifiedPageKey` 与 `queue.subscribe` 去重以根治 Step 8 冗余切号重验；收紧 `cleanupEphemeralPasswords`（处理 `in-flight` / `beforeSubmit` 竞态及非 2FA 平台暂停/锁死立即清密，保留手动暂停且仍有待执行项批次）；提升 `restorePersonalProfileBestEffort` 并实现 `loadPageAdminRoster` 个人主号态首次 `READ_FAILED` 自动切号重试 1 次及 `restorePersonalProfileAfterRoster()`（同步标记 `cancelPendingPageInvite`）。
- `extension/features/page-management.mjs`：在 `openAuthDrawer` 的 `onClose` 中非阻塞触发 `model?.restorePersonalProfileAfterRoster?.()` 自动切回个人主号。
- `extension/transports/two-step-verification.mjs`、`extension/session-provider.mjs`、`extension/environment.mjs`：新增 `TWO_STEP_REJECTED_META_CODES`（`1348092` / `1348131` / `1348029` / `1348075`）修复拒码透传；补齐 `callChallengeGraphql` 请求后身份 / `revision` / `beforeSend` 复核；全链路接入 `purgeStale` / `purgeForAccount`（`registerChallenge`、`sessionProvider` `onSessionChange`、`environment.mjs` `verifyIdentity`）。
- `extension/transports/page-session-transport.mjs`：`handleReadPageAdsEligibility` 在 user / business 作用域不符分支补齐白名单 `recordDiagnostic`（`stage: 'scope-mismatch'`）。
- `extension/transports/bm-session-transport.mjs`：`listBmPeopleAndInvites` SSR 预载分支将 `businessId` 校验收紧为 `!isNumericId(extracted.businessId) || extracted.businessId !== bmId`（fail-closed `READ_FAILED`）。
- `extension/features/bm-workbench.mjs`、`extension/ui/ops-drawer.mjs`：移除 `bm_invite` / `bm_remove_member` / `bm_remove_ad_account` 冗余 `clearActiveChallenge` 监听（仅保留 `bm_add_page`），并在 `ops-drawer` 聚合层 `subscribe` 与 `snapshot()` 中对 `finished` / `abandoned` 批次自动兜底清除 `activeChallenges`。
- `tests/wave9d-review-hardening-and-roster-ux.test.mjs`：新建 8 项回归测试（覆盖全部 Wave 9D 加固点与边界条件）。

#### 门禁实测摘要
- `node scripts/check.mjs --unit-only`：`exit=0`，5 类静态门禁 `findings: 0`，全量单元测试 `503/503` 通过（`fail 0 / skip 0 / cancelled 0`）。
- `node scripts/check.mjs`（`BypassSandbox: true`）：`exit=0`，总耗时 `117901 ms`，失败项 `0`：
  - 5 类静态门禁扫描全部 `PASS (findings: 0)`；
  - 全量单元测试全部通过；
  - `9/9` Chrome 隔离 QA 全绿（`chrome-smoke`、`chrome-queue`、`chrome-lookup`、`chrome-share`、`chrome-accept`、`chrome-assign`、`chrome-bm`、`chrome-page`、`chrome-bm-add-page`），所有脚本均记录 `HTTP(S) 请求 0，脚本错误 0`。
