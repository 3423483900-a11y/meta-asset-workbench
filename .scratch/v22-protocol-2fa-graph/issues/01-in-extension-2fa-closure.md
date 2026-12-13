Status: done
Track: 板块一（无头业务状态与安全内核）
Blocked by: None (can start immediately)

# 01: 补齐全链路插件内 2FA 闭环与挑战过期重触发验证

**What to build:**
将所有可能触发 Meta `2136001`（`SECURITY_CHALLENGE`）的无头队列与单次写/回查路径统一接入插件内 6–8 位人工验证码闭环（遵守 [ADR-0007](../../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) 与 [ADR-0009](../../../docs/adr/0009-anti-docid-rot-and-in-extension-closure.md)），并解决纯内存挑战 5 分钟 TTL 过期或重开工作台后仅残留原生链接而无验证入口的断点。

## Scope
1. 抽取统一的 `two-step-queue-helper`，收口以下 6 处漏接 `res.challenge` 的路径：
   - `bm-workbench.mjs`：`bm_connect`、`bm_invite`、`bm_remove_member`、`bm_remove_ad_account` 四条队列，以及 `bm_add_page` 的 `check`（回查）分支（清除硬编码的 `https://business.facebook.com/latest/settings/pages?...` 跳转文案）；
   - `bm-add-ad-account.mjs`：接收 `openVerificationDrawer` 并在 `submit`/`check` 捕获 `res.challenge`；
   - `page-admin-removal.mjs`：移除个人管理员/合作 BM 遇到 `2136001` 时唤起插件内验证并支持验过重试；
   - `page-workbench.mjs`：`page_auth` 的 `check`（回查）分支消费 `rosterRes.challenge`。
2. 确保 `callBizGraphql` / `callWwwGraphql` 在 `2136001` 且服务端业务载荷为空/`null` 时稳定标记 `serverConfirmedNotApplied: true`，验过后自动精准清理 `SECURITY_CHALLENGE` 停止位并原样重排续跑，避免误停在「待核验 + 已暂停」需手动点两次。
3. 提供窄而稳定的「挑战过期/丢失后插件内重新触发验证」无头方法（供板块二 `TaskQueuePanel` 调用）：仅在确认目标项未生效（或回查未应用）时受控重发一次以获取新 `encrypted_context` 并拉起 `TwoStepVerificationDialog`；仅当命中 `PASSKEY`、CAPTCHA、Checkpoint（`190/459`）、无可用验证码渠道或错满 3 次锁定时 fail-closed 降级 Meta 原生页。

## Acceptance criteria
- [x] 上述全部漏接路径在 `SECURITY_CHALLENGE` + 有效 `challengeId` 下均自动注册 `opsQueue.setActiveChallenge`、弹出插件内验证码窗口并在验过后自动续跑。
- [x] 内存挑战过期或重开恢复后，操作员可通过无头控制器重新触发获取新挑战，不再被迫跳原生页。
- [x] 面向 UI 的批次暂停提示不再拼接 `https://business.facebook.com/...` 原生链接（仅不可替代降级态保留安全白名单锚点）。
- [x] 遵守零落盘、零裸 `throw`、白名单脱敏诊断与 `ADR-0007` 错 3 次硬熔断红线。
- [x] 补齐单元测试并通过 `node scripts/check.mjs --unit-only`。
- [x] 完成后执行一轮 `dsh`（`--profile headless`）独立冷审验证并将结论记入 `## Comments`。

## Comments
- 2026-12-11: 由 `/btw` 规划支线创建并推送至板块一主对话。
- 2026-12-11: 完成 TDD 实施与 Standards + Spec 双轴自审修复：抽取 `extension/features/two-step-queue-helper.mjs`，统一 `session-base.mjs` 的 `isServerConfirmedNotApplied`（支持 `data: null/{}/{k:null}` 且对非对象 fail-closed），收口 6 处漏接 2FA 路径并在 `ops-drawer.mjs` 暴露窄接口 `opsQueue.retriggerChallenge(batchId)`、`entry.canRetriggerChallenge`、`entry.challengeFallback`（供板块二 `TaskQueuePanel` 消费）。
- 2026-12-11: 完成 `dsh.cmd --profile headless` 独立冷审验证。冷审判定初版票 01 FAIL，指出 3 项阻塞点并已逐项处置：① `session.mjs` 中 `allowSecurityChallengeRetrigger` 原逻辑在预检/读成功时即提前清停止位（fail-open）——已拆分为独立参数 `clearSecurityChallengeOnSuccess`，仅最终写操作或 `validateTwoStepCode(isCodeValid===true)` 可清停止位，预检 `switchPageProfile`/`reauthPagePassword` 与只读 `readBmInvitation` 绝不提前清停止位，并新增 Slice 4c 回归单测；② `page-workbench.mjs` `observedQueue` 漏代理 `markRetriggerSubmitted`/`markRetriggerResolved`——已补齐代理确保 `page_auth` 重触发回查生效后自动收敛至 `finished`；③ `readPageAdminPermissions` 现网走 SSR preload 不会主动产出 `challengeId`，`page_auth` `check` 分支消费 `rosterRes.challenge` 属防御性接入，无 `challengeId` 时按 ADR-0007 fail-closed 降级。修复后全量单测（519/519）与 5 项静态门禁均全绿，零 `ui-src` 改动。
