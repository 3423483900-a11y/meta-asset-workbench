# V2 工作台任务清单与分波次执行顺序

本清单对应 [V2 规格说明](spec.md)。**Wave 0–9D（`#01`–`#40`）与收尾复盘文档/门禁加固（`#41`）已全部验收放行并结项，Meta 资产工作台 V2 正式 1.0 封版（1.0 Official Ship）**（5 类静态门禁 `findings: 0` + `504/504` 单元测试 + `9/9` Chrome 隔离 QA 全绿；已验活契约 **24 项读 + 16 项写**；三大业务域及插件内 6–8 位邮箱验证码全链路闭环均已真机实测 PASS，归档于 [wave9c-live-e2e-pass.md](wave9c-live-e2e-pass.md) 与 [wave6-9d-retro.md](wave6-9d-retro.md)）。

---

## Wave 0：工程基建与门禁底座（已验收放行 · 结项）

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 01 | [统一门禁脚本与本机环境文档](issues/01-check-gate-and-local-env.md) | 无 | `scripts/check.mjs`、`docs/agents/local-env.md`、`tests/check-gate.test.mjs` | 已放行（`scripts/check.mjs` 全绿） |
| 02 | [交接索引补齐与 AGENTS 导航指针](issues/02-handoff-and-agents-nav.md) | 01、03 | `docs/HANDOFF-V1-ARCHITECTURE.md`、`AGENTS.md` | 已放行（35 链接全有效） |
| 03 | [编码规范与现网抓包手册](issues/03-coding-standards-and-capture-playbook.md) | 无 | `CODING_STANDARDS.md`、`docs/agents/live-capture-playbook.md` | 已放行 |
| 04 | [诊断白名单扩展与摘要导出底座](issues/04-diagnostics-whitelist-and-copy.md) | 无 | `extension/session-diagnostics.mjs`、`tests/session-diagnostics.test.mjs` | 已放行 |

---

## Wave 1：新壳层、诊断复制、像素管理无损迁移与 V1-RETRO 闭环（已验收放行 · 结项）

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 05 | [公共会话基座抽离、禁裸 throw 与 V1-RETRO 回归加固](issues/05-transport-base-and-v1-retro-hardening.md) | 01–04 | `extension/transports/session-base.mjs`、加固 `meta-session-transport.mjs` / `environment.mjs`、`tests/session-base-and-retro.test.mjs` | 已放行 |
| 06 | [V2 纯黑白暗黑 4 入口壳层、仪表盘诊断复制与右侧操作记录底座](issues/06-v2-shell-dashboard-and-ops-drawer.md) | 01–04 | 纯黑白暗黑 `shell.css` / `flows.css`、4 入口 `workbench.html` / `workbench.mjs`、`extension/ui/ops-drawer.mjs`、`tests/v2-shell-dashboard.test.mjs` | 已放行 |
| 07 | [像素管理 V1 闭环无损迁移与跨 BM 自动拆批](issues/07-pixel-management-v2-migration.md) | 05、06 | `extension/features/pixel-workbench.mjs`、`pixel-management.mjs`、`registry.json`、`tests/pixel-v2-workbench.test.mjs` | 已放行 |
| 08 | [Wave 1 全量 Chrome 隔离 QA 适配与统一门禁收口](issues/08-wave1-chrome-qa-and-gate-green.md) | 06、07 | `qa/workbench-actions.mjs`、`qa/chrome-{smoke,queue,lookup,share,accept,assign}.mjs`、`qa/README.md` | 已放行（`358/358` 单测 + `6` 组 QA 全绿） |

---

## Wave 2：BM 管理核心能力（已验收放行 · 结项）

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 09 | [BM 传输基座与 V2 串行队列底座升级](issues/09-bm-transport-and-v2-batch-queue.md) | 05–08 | `extension/transports/bm-session-transport.mjs`、退役 `26929347616691112` 与 `7549643858456643`、`batch-queue.mjs` / `ops-drawer.mjs` / `session.mjs` V2 升级、`tests/bm-transport-and-queue.test.mjs` | 已放行 |
| 10 | [BM 管理工作台：按需更新、接入 BM 与增加授权](issues/10-bm-workbench-list-connect-and-invite.md) | 09 | `extension/features/bm-workbench.mjs`、`bm-management.mjs`、`bm-fixtures.mjs`、`bm-management.contracts.json`、`registry.json`、`tests/bm-workbench.test.mjs` | 已放行 |
| 11 | [BM 管理：删除授权（删除管理员与删除广告账户）](issues/11-bm-remove-auth-admin-and-ad-accounts.md) | 10 | 扩展 `bm-workbench.mjs` / `bm-management.mjs`（单 BM 限制、当前账号三重保护、`owned` vs `client`、二次确认、切号熔断）、`tests/bm-remove-auth.test.mjs` | 已放行 |
| 12 | [Wave 2 全量 Chrome 隔离 QA 与统一门禁收口](issues/12-wave2-chrome-qa-and-gate-green.md) | 10、11 | `qa/workbench-actions.mjs`、`qa/chrome-bm.mjs`、接入 `scripts/check.mjs`（7 组 QA）、`tests/check-gate.test.mjs`、`qa/README.md` | 已放行（`380/380` 单测 + `7` 组 QA 全绿） |

---

## Wave 3：主页管理与个人批量授权（已验收放行 · 结项）

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 13 | [主页传输基座、WebCrypto 本地加密与个人作用域](issues/13-page-transport-crypto-and-personal-scope.md) | 05–09 | `extension/transports/password-envelope.mjs`、`page-session-transport.mjs`、`session.mjs` `PERSONAL` 作用域、`PAGE_SESSION_OPERATIONS`、`tests/page-transport-and-crypto.test.mjs` | 已放行 |
| 14 | [主页管理工作台：完整分页更新与个人批量授权](issues/14-page-workbench-list-and-bulk-auth.md) | 13 | `extension/features/page-workbench.mjs`、`page-management.mjs`、`page-fixtures.mjs`、`page-management.contracts.json`、`registry.json`、`tests/page-workbench.test.mjs` | 已放行 |
| 15 | [主页管理：管理员列表、撤销待处理授权与纯本地变更流水](issues/15-page-admin-roster-and-local-audit-log.md) | 14 | 扩展 `page-workbench.mjs` / `page-management.mjs`（四段名册、双轨 ID、撤销待处理授权、纯本地脱敏流水）、`tests/page-roster-and-audit.test.mjs` | 已放行 |
| 16 | [Wave 3 全量 Chrome 隔离 QA 与统一门禁收口](issues/16-wave3-chrome-qa-and-gate-green.md) | 14、15 | `qa/workbench-actions.mjs`、`qa/chrome-page.mjs`、接入 `scripts/check.mjs`（8 组 QA）、`tests/check-gate.test.mjs`、`qa/README.md` | 已放行（`401/401` 单测 + `8` 组 QA 全绿） |

---

## Wave 4：BM 增加资产（增加主页）与全量门禁收口（已验收放行 · 结项）

> **现网契约与 2FA 纪律**：`resolveBmPage`、`claimBmPage` 与 `requestBmPageAccess` 均已由 [DSH-1 契约实测](../bm-add-page/contracts.md) 现网验活并双向登记至 `session-contracts.json`；**未登记或调用任何 2FA 发码/校验 mutation**，遇 `2136001` / `challenge_type: "reauth"` 一律熔断暂停并引导前往 Meta 原生页手动完成验证。

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 17 | [BM 增加主页传输基座、3 跳双 ID 互证与 2FA 熔断映射](issues/17-bm-add-page-transport-and-dual-id.md) | 09、12 | `session-base.mjs`、`contract-adapter.mjs`、`session-contracts.json`、`bm-session-transport.mjs`、`tests/bm-add-page-transport.test.mjs` | 已放行 |
| 18 | [BM 管理工作台：增加资产（增加主页）双分支流程、双 ID 核对与 2FA 引导](issues/18-bm-add-page-workbench-and-ui.md) | 17 | `bm-management.contracts.json`、`bm-fixtures.mjs`、`bm-workbench.mjs`、`bm-management.mjs`、`tests/bm-add-page-workbench.test.mjs` | 已放行 |
| 19 | [Wave 4 全量 Chrome 隔离 QA 与统一门禁收口](issues/19-wave4-chrome-qa-and-gate-green.md) | 18 | `qa/workbench-actions.mjs`、`qa/chrome-bm-add-page.mjs`、接入 `scripts/check.mjs`（9 组 QA）、`tests/check-gate.test.mjs`、`qa/README.md` | 已放行（`413/413` 单测 + `9` 组 QA 全绿） |

---

## Wave 5：V2 双轴审校修复、环境复盘与领域文档收口（已验收放行 · 结项）

> **无外部依赖收口波次**：本波次源自 Wave 0–4 结项后的双轴 `/code-review`（Standards + Spec）、`/retro` 与 `/domain-modeling` 审校结论，已全部独立验收放行。

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 20 | [V2 双轴审校硬缺陷修复与安全边界精修](issues/20-v2-code-review-hardening-and-fixes.md) | 19 | 修复 `requestBmPageAccess` 回查、`bm_connect` 会话令牌隔离、账号级 2FA/登录熔断联动、主页双轨 ID/密码生命周期、BM 裸内部 ID 兼容等，`tests/v2-code-review-fixes.test.mjs` | 已放行（`419` 单测 + `9` 组 QA 全绿） |
| 21 | [V2 复盘收口：工程文档同步、抓包手册升级与静态门禁加固](issues/21-v2-retro-docs-and-gate-hardening.md) | 20 | `README.md`、`docs/HANDOFF-V2-ARCHITECTURE.md`、`live-capture-playbook.md`、`CODING_STANDARDS.md`、`scripts/check.mjs`、`tests/check-gate.test.mjs` | 已放行（5 类静态门禁 + `421/421` 单测全绿） |
| 22 | [V2 领域术语表扩充与核心架构决策记录（ADR-0006–0008）](issues/22-v2-domain-glossary-and-adrs.md) | 20 | `GLOSSARY.md`、`docs/adr/0006–0008`、`docs/agents/domain.md` | 已放行（术语表 + `ADR-0006–0008`） |

---

## Wave 6：现网验活真实写契约分批解锁与审校加固（已验收放行 · 结项）

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 23 | [解锁 BM 人员多页分页、`cancelBmInvite` 与 `inviteBmMember`（EMPLOYEE）真实契约](issues/23-unlock-bm-people-paging-invite-and-cancel.md) | 20、21、22 | `contract-adapter.mjs`、`session-contracts.json`、`bm-session-transport.mjs`、`bm-workbench.mjs`、`HANDOFF-V2-ARCHITECTURE.md`、`tests/bm-live-unlock-contracts.test.mjs` | 已放行（`426` 单测 + `9` 组 QA 全绿） |
| 24 | [解锁 `inviteBmMember`（ADMIN）完整 10 项 `task_id` 真实契约](issues/24-unlock-bm-invite-admin-task-ids.md) | 23 | `session-contracts.json`、`HANDOFF-V2-ARCHITECTURE.md`、`tests/bm-live-unlock-contracts.test.mjs` | 已放行（`426` 单测 + 5 类静态全绿） |
| 25 | [解锁 BM 剩余 4 项真实契约（`readBmInvitation` / `acceptBmInvitation` / `removeBmMember` / `removeBmAdAccount`）](issues/25-unlock-bm-remaining-writes.md) | 23、24 | `contract-adapter.mjs`、`session-contracts.json`、`bm-session-transport.mjs`、`bm-workbench.mjs`、`HANDOFF-V2-ARCHITECTURE.md`、`tests/bm-live-unlock-contracts.test.mjs` | 已放行（`432` 单测 + 5 类静态全绿） |
| 26 | [解锁公共主页个人批量授权 5 项写/解析契约与非空邀请 SSR 主键](issues/26-unlock-page-writes.md) | 25 | `contract-adapter.mjs`、`session-contracts.json`、`session-provider.mjs`、`page-session-transport.mjs`、`page-workbench.mjs`、`HANDOFF-V2-ARCHITECTURE.md`、`tests/page-live-unlock-contracts.test.mjs` | 已放行（`440` 单测 + 5 类静态 + 9 组 QA 全绿） |
| 27 | [Wave 6 双轴代码审校硬缺陷修复与现网边界加固](issues/27-wave6-code-review-hardening.md) | 26 | `session-provider.mjs`、`bm-session-transport.mjs`、`page-session-transport.mjs`、`bm-workbench.mjs`、`page-workbench.mjs`、`tests/wave6-code-review-fixes.test.mjs` | 已放行（`447` 单测 + 5 类静态 + 9 组 QA 全绿） |

---

## 后续收口项（Wave 7 实机修补与 `ready-for-human` 终验）

> **Wave 7 实机诊断依据**：来自独立测试窗口实机反馈与 100% 只读最小抓包报告 [Wave 7 实机只读诊断报告](wave7-live-diagnosis.md)（已核准定向解冻 `extension/meta-session-transport.mjs`、保留深炭灰极简黑白风并保留主页「投放资格」列）。

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 28 | [Wave 7 P0 现网阻断修复与主页「投放资格」真实数据源接入](issues/28-wave7-p0-live-blockers-and-page-eligibility.md) | 27 | `meta-session-transport.mjs`、`pixel-workbench.mjs`、`pixel-management.mjs`、`session-provider.mjs`、`contract-adapter.mjs`、`session-contracts.json`、`bm-session-transport.mjs`、`page-session-transport.mjs`、`page-workbench.mjs`、`page-management.mjs`、`tests/wave7-p0-live-fixes.test.mjs` | 已放行（`451` 单测 + 5 类静态全绿） |
| 29 | [Wave 7 P1 全链路响应提速与实时进度反馈](issues/29-wave7-p1-latency-and-concurrency.md) | 28 | 精简 `partner_relationships`、像素跨 BM 受控并发与 `collectBizDatasets`/`verifyDatasetBanner` 短时内存缓存、全链路阶段进度提示、`tests/wave7-p1-performance.test.mjs` | 已放行（`459` 单测 + 5 类静态 + 9 组 QA 全绿） |
| 30 | [Wave 7 P2 交互反馈、Windows 字体清晰度与深炭灰布局重构](issues/30-wave7-p2-ui-feedback-typography-and-layout.md) | 29 | `shell.css`、`ui/flows.css`、`ui/controls.js`、三页顶栏/工具栏对齐图 8/9、清除 `-webkit-font-smoothing`、主页归属简化、`qa/workbench-actions.mjs` & `qa/chrome-*.mjs` | 已放行（`459` 单测 + 5 类静态 + 9 组 QA 全绿） |

---

## Wave 8：实机写/解析协议根治与 UI 细节清理（已验收放行 · 结项）

> **Wave 8 实机诊断依据**：来自窗口 A / B 受控实机复现与 Meta 原生对照抓包报告 [Wave 8 受控实机故障诊断报告](wave8-live-diagnosis.md)（严禁操作广告账户；彻底剔除速推帖子；移除 BM「认证状态」列）。

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 31 | [Wave 8 实机写/解析协议根治、CAA 密码公钥升级与主页广告资格权威数据源](issues/31-wave8-live-protocol-crypto-and-eligibility.md) | 30 | `password-envelope.mjs` CAA 公钥、`session-base.mjs` NDJSON 合并与脱敏错误码透出、`bm-session-transport.mjs` 裸 ID 规范化与 `ADDITIONAL_ADMIN_APPROVAL` 审批流、`page-session-transport.mjs` `AccountQualityUserPagesWrapper_UserPageQuery` 升级、`tests/wave8-live-protocol-fixes.test.mjs` | 已放行（`469/469` 单测 + 5 类静态 + 9 组 QA 全绿） |
| 32 | [Wave 8 UI 细节清理、移除「认证状态」列与全量 QA 闭环](issues/32-wave8-ui-cleanup-and-full-qa.md) | 31 | 修复字面量 `null` 渲染、移除 BM「认证状态」列、移除审批中成员禁选徽章、`tests/wave8-ui-fixes.test.mjs`、`qa/chrome-bm.mjs` | 已放行（`469/469` 单测 + 5 类静态 + 9 组 QA 全绿） |

---

## Wave 8.5：实机复测残余双缺陷微修（已验收放行 · 结项）

> **Wave 8.5 只读探针依据**：来自窗口 A 定向只读探针报告 [Wave 8.5 实机定向探针报告](wave85-live-diagnosis.md)。

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 33 | [Wave 8.5 BM 人员顶层 `edge.*` 列解析、审批态透传与现代 `PROFILE_PLUS_ADVERTISE` 判定](issues/33-wave85-bm-edge-parsing-and-profile-plus-advertise.md) | 32 | `bm-session-transport.mjs` `edge.*` 列兼容、`bm-workbench.mjs` 审批态透传与 `did_pass_policy` 判定、`page-session-transport.mjs` & `page-management.mjs` `PROFILE_PLUS_ADVERTISE` 支持、`tests/wave85-live-fixes.test.mjs` | 已放行（`472/472` 单测 + 5 类静态 + 9 组 QA 全绿） |

---

## Wave 8.6：BM 当前登录账号权威自身识别加固（已验收放行 · 结项）

> **Wave 8.6 Probe H 依据**：来自窗口 A 只读探针报告 [Wave 8.6 Probe H 诊断报告](wave86-probe-h-diagnosis.md)。

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 34 | [Wave 8.6 BM 当前登录账号权威自身识别加固（`readSelfBusinessUsers`）](issues/34-wave86-self-business-user-protection.md) | 33 | `session-contracts.json` & `contract-adapter.mjs`、`bm-session-transport.mjs` `handleReadSelfBusinessUsers` 纯内存缓存、`bm-workbench.mjs` `BusinessUser.id` 三重保护、`tests/wave86-self-business-user.test.mjs` | 已放行（`476/476` 单测 + 5 类静态 + 9 组 QA 全绿） |

---

## Wave 8.7：密码信封 Poly1305 素数模数修复与 RFC 向量加固（已验收放行 · 结项）

> **Wave 8.7 监控依据**：来自 Re-Test 1b 纯被动 CDP 监控与本地零网络 RFC 向量核验报告 [Wave 8.7 Re-Test 1b 密码加密诊断报告](wave87-retest1b-crypto-diagnosis.md)。

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 35 | [Wave 8.7 修复密码信封 Poly1305 素数模数缺陷与 RFC 8439 向量校验加固](issues/35-wave87-poly1305-prime-fix-and-rfc-vectors.md) | 34 | `password-envelope.mjs` 修正 Poly1305 素数 `(1n << 130n) - 5n`、`tests/page-transport-and-crypto.test.mjs` RFC 8439 向量与 MAC 强校验 | 已放行（`477/477` 单测 + 5 类静态 + 9 组 QA 全绿） |

---

## Wave 9：1.0 封版收口（双轴审校清零、视角体验与插件内 6 位安全验证码 1.0 闭环）

> **Wave 9 依据**：Wave 7–8.7 双轴 `/code-review` 结论 + `/grill-with-docs` 与现网 Stage 1 + 1b 纠偏决策（问题 1 视角无感兼容与自动切回个人号；问题 2 仅人工手填 6 位安全验证码：`EMAIL` 主渠道 + `WHATSAPP`/`SMS` 多方式切换 + 前向兼容 `TOTP`，`PASSKEY`/CAPTCHA fail-closed 降级原生页，错 3 次锁死，验过原样重试续跑，修订 `ADR-0007`）。

| 编号 | 任务 | 直接前置 | 核心交付物 | 验收状态 |
| --- | --- | --- | --- | --- |
| 36 | [Wave 9A 双轴审校硬缺陷清零、主页视角无感兼容与自动切回个人号](issues/36-wave9a-code-review-hardening-and-profile-ux.md) | 35 | 修复双轴审校 7 项硬缺陷、任意视角预览与终态自动切回个人主号、修订 `ADR-0005`、同步 `local-env.md`、`tests/wave9a-review-and-profile-ux.test.mjs` | 已放行（`485/485` 单测 + 5 类静态 + 9 组 QA 全绿） |
| 37 | [Wave 9B 插件内 6 位安全验证码传输底座、纯内存 Vault、会话解闸与 ADR-0007 修订](issues/37-wave9b-two-step-verification-transport-and-adr.md) | 36 + Stage 1/1b 归档 | 修订 `ADR-0007`、外置 4 项验证契约、`two-step-verification.mjs` 纯内存 Vault 与传输、`page`/`bm` 传输接入、`session.mjs` 精准解闸、`tests/wave9b-two-step-transport.test.mjs` | 已放行（`490/490` 单测 + 5 类静态 + 9 组 QA 全绿） |
| 38 | [Wave 9B 插件内 6 位验证码抽屉、错 3 次熔断与自动原样重试续跑闭环](issues/38-wave9b-two-step-ui-drawer-and-queue-resume.md) | 37 | `batch-queue.mjs` 安全原样重试、`verification-drawer.mjs` 6 位码抽屉、`ops-drawer` / `page` / `bm` / `workbench` 联动、错 3 次锁死、验过续跑与 QA 闭环 | 已放行（`495/495` 单测 + 5 类静态 + 9 组 QA 全绿） |
| 39 | [Wave 9C 支持 6–8 位安全验证码输入与校验（修复 8 位邮箱码被截断）](issues/39-wave9c-two-step-6-to-8-digit-code-support.md) | 38 + Step 7 实机诊断 | 放宽 `VALID_CODE_RE` 至 `/^\d{6,8}$/`、`verification-drawer.mjs` `maxlength: '8'`、同步 `ADR-0007` 与 6–8 位单测覆盖 | 已放行（`495/495` 单测 + 5 类静态 + 9 组 QA 全绿） |
| 40 | [Wave 9D 双轴审校硬缺陷加固、免重切直发与主页管理员列表视角自愈](issues/40-wave9d-review-hardening-and-roster-ux.md) | 39 + 1.0 终验与双轴审校 | 打包修复 Wave 9 双轴审校硬缺陷（`session.mjs` / `batch-queue.mjs` / `two-step-verification.mjs` / `bm-session-transport.mjs` / `page-session-transport.mjs`）与真机 Step 8 免重切直发、Step 10 管理员列表自动切号与关闭复原 | 已放行（`503/503` 单测 + 5 类静态 + 9 组 QA 全绿） |
| 41 | [Wave 9 收尾复盘：1.0 封版文档同步、抓包手册升级与 2FA 脱敏静态门禁加固](issues/41-wave9-retro-1-0-docs-and-gate-hardening.md) | 40 + Wave 6–9D `/retro` | 同步 `HANDOFF-V2-ARCHITECTURE.md` / `README.md` / `live-capture-playbook.md` / `domain.md` / `CODING_STANDARDS.md`，并在 `scripts/check.mjs` 新增 2FA 高敏载荷泄漏静态扫描与单测（零 `extension/` / `qa/` 改动） | 已放行（`504/504` 单测 + 5 类静态全绿） |

| 阶段 | 范围摘要 | 前置条件 |
| --- | --- | --- |
| **`ready-for-human` 1.0 全链路终验** | 核心闭环已在 [wave9c-live-e2e-pass.md](wave9c-live-e2e-pass.md) 真机实测 PASS；可选 Step 10 复验经确认跳过，P2 测试邀请可由操作员随时在 Meta 原生页手动撤销 | Wave 0–9D（`#01`–`#40`）全量门禁全绿（已通过） |
| **收尾 `/retro` 与 1.0 正式封版** | 已归档至 [wave6-9d-retro.md](wave6-9d-retro.md)，收尾文档与 2FA 脱敏静态门禁票 `#41` 已验收放行，**1.0 正式封版** | 已结项放行（`504/504` 单测 + 5 类静态 + 9 组 QA 全绿） |
| **结构深化（1.0 封版后 Backlog）** | `/improve-codebase-architecture` 拆分 >1,500 行大模块与抽取 `session-base.mjs` 公共逻辑 | 1.0 正式封版后进入 Backlog |

> **Wave 2–4 高敏写防风控基线**：BM 成员邀请、移除管理员、BM 增加主页与公共主页个人批量授权的串行队列随机间隔统一维持 **`5–12 秒`**，且单批上限约束为 **`≤ 15 项`**（`接入 BM` 保留单次最多 100 条邀请链接并保守串行执行）。
