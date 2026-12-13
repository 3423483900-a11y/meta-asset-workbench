# 05 BM 增加广告账户与公共主页移除个人管理员/合作 BM 闭环

Status: ready-for-agent

## 范围与目标

严格按 [CODING_STANDARDS.md](../../../CODING_STANDARDS.md) 深模块拆分红线落地两项新增业务闭环（所有新契约须先经测试窗口 A 只读/最小验活，零硬编码 `doc_id`）：

1. **BM 增加广告账户**（新建 `extension/transports/bm-ad-account-write-transport.mjs` 与 `extension/features/bm-add-ad-account.mjs`）：
   - 在 BM「增加资产」抽屉内与「增加主页」并列切换；
   - 支持 **`申请访问权限`**（默认，含 `完全管理` / `广告管理` / `仅查看` 三档）与 **`获取归属权`**（带不可逆提示）；
   - 兼容纯数字或 `act_` 前缀输入，单批上限 `≤ 15` 项，串行节流并写后回查。
2. **主页移除个人管理员与合作 BM**（新建 `extension/transports/page-admin-removal-transport.mjs` 与 `extension/features/page-admin-removal.mjs`）：
   - 解锁 `removePagePersonalAdmin`（移除个人管理员）与 `removePagePartnerBm`（移除**合作 BM**）；
   - 强制保护：禁止移除当前登录 FB 账号自身、禁止误把**归属 BM** 当**合作 BM** 移除；
   - 复用 [ADR-0008](../../../docs/adr/0008-local-password-envelope-and-controlled-remember-exception.md)「记住密码」与 `#PWD_BROWSER:5` 本地加密重验。
3. 新增单元测试 `tests/v21-bm-add-ad-account-and-page-removal.test.mjs`。

## 验收命令

- `node scripts/check.mjs --unit-only` 退出码 `0`

## Comments

- **2026-12-08（Wave 3 实施与验收）**：
  - 已在测试窗口 A（`127.0.0.1:9222`）只读核对 `fbspider.com` 静态 JS Bundle 契约，并在 `extension/config/session-contracts.json` 与 `extension/contract-adapter.mjs` 外置登记 `requestBmAdAccountAccess`（`BizKitSettingsRequestAdAccountAccessMutation` + 三档 `roleMap`）、`claimBmAdAccount`（Graph REST `POST /{bmId}/owned_ad_accounts`）、`removePagePersonalAdmin`（`ProfilePlusRemoveCoreAppAdminMutation`）与 `removePagePartnerBm`（`ProfilePlusRemoveAgencyMutation`），源码零硬编码 `doc_id`。
  - 新建深模块 `extension/transports/bm-ad-account-write-transport.mjs`、`extension/features/bm-add-ad-account.mjs`、`extension/transports/page-admin-removal-transport.mjs` 与 `extension/features/page-admin-removal.mjs`，并分别委托接入 `bm-session-transport.mjs`、`bm-workbench.mjs`、`bm-management.mjs`、`bm-fixtures.mjs`、`page-session-transport.mjs`、`page-workbench.mjs`、`page-management.mjs` 与 `page-fixtures.mjs`；严格落实禁止移除当前登录 FB 账号自身（`SELF_REMOVAL_BLOCKED`）与禁止误把归属 BM 当合作 BM 移除（`OWNER_BM_REMOVAL_BLOCKED`）保护，复用 ADR-0008 `#PWD_BROWSER:5` 密码重验。
  - 新增单元测试 `tests/v21-bm-add-ad-account-and-page-removal.test.mjs`，全量运行 `node scripts/check.mjs --unit-only` 通过（527/527 全部通过，静态门禁 0 告警，退出码 `0`）。
