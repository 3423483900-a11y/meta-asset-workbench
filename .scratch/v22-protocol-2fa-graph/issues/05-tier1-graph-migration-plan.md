Status: done
Track: 板块一（Phase C · Tier 1 Graph 迁移）
Blocked by: None (02 与 04 已完成；M1/M4 延后至具备可删测试资产后再迁)

# 05: 按 ask-matt 主流程落地已验活 Tier 1 Graph REST 迁移（ADR-0009 第 1 层）

**What to build:**
基于 [04-har-verification-m1-m6.md](04-har-verification-m1-m6.md) 的现网真机验活证据，在板块一主对话中按 `.dsh/skills/ask-matt/SKILL.md` 推进 `/grill-with-docs`（修订 ADR-0009）→ `/to-spec` → `/to-tickets`（或直接按垂直切片实施）→ `/tdd` → `/code-review` → `dsh` 独立冷审 → `/retro`，将已真机实锤且零 `2136001` 触发的 BM 邀请与撤销契约迁移至 **Browser Session 通道内部**的 Graph REST 实现，同时收敛 `EAAG` 无效回退与同步文档。

## Verified In-Scope（严格对齐票 04 实测证据与现网契约层约束）
1. **Browser Session 专属 `graph.facebook.com` 传输辅助层（严守双通道硬隔离）**：
   - 现有 `callAdsGraph` 指向 `adsmanager-graph.facebook.com`，而 M2/M3 实测验证主机为 **`https://graph.facebook.com`**（依赖票 02 已注册的 DNR 规则 `1005`）；
   - 按 `CODING_STANDARDS.md §1.3`（`bm-session-transport.mjs` 已超 3,500 行预警线，禁止继续向单一巨型文件追加），**必须拆出独立深模块**（如 `extension/transports/bm-graph-member-transport.mjs`）承载 **Browser Session 专属** `callWebGraph`（`https://graph.facebook.com`，`credentials: 'include'`，绑定 `beforeSend`/身份二次复核/错误归一化/白名单诊断）及 `inviteBmMember` / `cancelBmInvite` Graph 写处理，**严禁复用或降级至 Official Graph `v24.0` 的 `extension/graph-transport.mjs`**（[ADR-0004](../../../docs/adr/0004-browser-session-transport.md)）。
2. **`extension/contract-adapter.mjs` 契约准入补齐（阻塞点修复）**：
   - `inviteBmMember` 已支持 `strategy: "graph"`（`path: ["{bmId}", "business_users"]`）；
   - **`cancelBmInvite` 当前在 `contract-adapter.mjs:330-334` 硬性限定 `strategy === 'graphql'`**，必须扩展为同时允许 `strategy === 'graph'` 且 `path.join('/') === '{pendingInviteId}'`（或保持兼容既有 `graphql` 契约校验），避免实机模式下 `availability('cancelBmInvite')` 返回 `CONTRACT_UNCONFIGURED`。
3. **`inviteBmMember` 迁移至 Graph REST（基于 M2 实测，附 `ADMIN` 核验边界）**：
   - 契约外置至 `extension/config/session-contracts.json`：`strategy: "graph"`、`apiVersion: "v25.0"`、`token: "EAAI"`、`path: ["{bmId}", "business_users"]`（移除写主路对 `39532083969769717` 的静态依赖）；
   - 请求：`POST https://graph.facebook.com/v25.0/{bmId}/business_users`（`application/x-www-form-urlencoded`：`email` + `role` + `access_token`）；
   - **证据诚实边界**：票 04 M2 现网实锤了 `role=EMPLOYEE` 返回纯数字 `id` 与 `pending_users` 回查命中 `PENDING_INTEGRITY_REVIEW`；`role=ADMIN` 与平台拒收错误码 `100/1752206` 属 `fbspider` 静态参考而非 M2 实抓产物——在 `/grill-with-docs` 阶段需明确决策：① 开码前或验收前用可控测试邮箱补 1 次可逆 `role=ADMIN` 最小验活（随后 M3 撤销），或 ② 仅 `EMPLOYEE` 切 Graph 而 `ADMIN` 暂留 BizKit 直至实测；错误映射对未知 `code/subcode` 一律保守按标准 `classifyMetaError` 归一化，不伪造未观测分支；
   - 写后回查：识别 `PENDING_INTEGRITY_REVIEW` 为待审批/待审核有效态，严禁误判失败；保留 `2136001` / `190` / 限流熔断与 `two-step-queue-helper` 兜底。
4. **`cancelBmInvite` 迁移至 Graph REST（基于 M3 实测）**：
   - 契约外置至 `extension/config/session-contracts.json`：`strategy: "graph"`、`apiVersion: "v19.0"`、`token: "EAAB"`、`path: ["{pendingInviteId}"]`（移除写主路对 `9598002093655175` 的静态依赖）；
   - 请求：改写现有 `DELETE + business` 分支，严格按 M3 实测线格式发 `POST https://graph.facebook.com/v19.0/{pendingInviteId}`（`application/x-www-form-urlencoded`：`method=delete` + `access_token=@EAAB@`）；
   - 回执判定：严格校验 `success === true` 且经写后回查确认该待处理邀请已消失。
5. **清理 `EAAG` 失效回退依赖**（M0 实锤 `/latest/settings/` 不再内嵌 `EAAG`）：
   - 审计 `session-contracts.json` 与 `bm-session-transport.mjs` / `meta-session-transport.mjs`，确保常规 BM / 像素读写不把 `EAAG` 作为有效令牌回退触发无意义告警（保留 `getBusinessSettingsSession` 提取 `fb_dtsg`/`lsd` 的能力）。
6. **文档与 ADR 同步**：
   - 更新 `docs/adr/0009-anti-docid-rot-and-in-extension-closure.md`、`docs/META-PROTOCOL-REFERENCE.md` 与 `docs/HANDOFF-V2-ARCHITECTURE.md`，准确记录已迁 Graph 的契约、M0/M2/M3/M5/M6 实测结论（明确 M6 保守维持 `assetFilters: {}`，M5 `shared_agencies` 仅作只读辅助定位且不替代 ADR-0005 权限互证）。

## Explicitly Deferred Out of Scope（严守先验活后编码与跨板块红线）
- `removeBmAdAccount`（M1）与 `removeBmMember`（M4）：因白名单 BM 内无专用可销毁测试共享广告账户/测试成员，本票**禁止盲迁**，维持现网已验活的 BizKit 路径（含双人审批流）不变；后续具备可销毁测试对象完成 M1/M4 验活后另开独立票迁移。
- **严禁触碰 `ui-src/` 与 `extension/ui-dist/`**（板块二物理边界）。
- 严禁复用 `RETIRED_DOC_IDS` 黑名单中的任何 `doc_id`。

## Acceptance criteria
- [x] 新增 Browser Session 专属 `graph.facebook.com` 辅助调用，与 `extension/graph-transport.mjs`（Official Graph `v24.0`）严格隔离，零跨通道降级或混用。
- [x] `extension/contract-adapter.mjs` 完整支持 `cancelBmInvite` 的 `strategy: "graph"` 契约校验，实机 `availability('cancelBmInvite')` 与 `availability('inviteBmMember')` 均返回 `ok: true`。
- [x] `inviteBmMember`（遵循 `ADMIN` 核验边界）与 `cancelBmInvite`（`POST` + `method=delete`）完成 Graph REST 迁移，契约外置且无任何源码硬编码 `doc_id`；`PENDING_INTEGRITY_REVIEW` 与错误分支均有全链穿透单测。
- [x] 同步更新 `ADR-0009` 与 `docs/META-PROTOCOL-REFERENCE.md`，且全仓文档 100% 脱敏。
- [x] 运行全量 `node scripts/check.mjs`（5 项静态扫描 + 全量单测 + 9 组 Chrome 隔离 QA）退出码 `0`。
- [x] **强制收口验证**：完成后调用本机 `D:\工具\deepseek harness\resources\runtime\cli\bin\dsh.cmd --profile headless` 执行一轮独立冷审验证（对照 `CODING_STANDARDS.md`、`docs/META-PROTOCOL-REFERENCE.md`、ADR-0004/0007/0009 与本票验收项），把结论与修复项回填至 `## Comments`。
- [x] 全量收口后在同一会话运行 `/retro` 沉淀防回归规则。

## Comments
- 2026-12-11: 由 `/btw` 规划支线创建，待 `02` 与 `04` 解锁后启动。
- 2026-12-12: 票 `02` 与票 `04` 均已收口；结合首轮 `dsh` 冷审意见补齐 `extension/contract-adapter.mjs` `cancelBmInvite` 准入改造、Browser Session 专属 `graph.facebook.com` + `POST method=delete` 传输契约与 `ADMIN` 实测边界声明，现更新为 `ready-for-agent`。
- 2026-12-12: **实施完成**：
  - 新增深模块 `extension/transports/bm-graph-member-transport.mjs`（Browser Session 专属 `callWebGraph` 直连 `https://graph.facebook.com`，零导入 `extension/graph-transport.mjs`，内含令牌前与发包前/后双门禁、身份漂移阻断、错误归一化与零裸 `throw`），并在 `extension/transports/bm-session-transport.mjs` 委托调用 `handleInviteBmMember` / `handleCancelBmInvite`（净减约 204 行内联代码）。
  - 扩展 `extension/contract-adapter.mjs`：允许 `cancelBmInvite` 使用 `strategy: "graph"`（`path: ["{pendingInviteId}"]`）并保留 `graphql` 兼容；收紧 `inviteBmMember`（`strategy: "graph"`）的 `constants.graphRoles` 强校验（非空数组且仅允许 `EMPLOYEE`/`ADMIN`）。
  - 迁移 `extension/config/session-contracts.json`：`inviteBmMember`（`v25.0`、`EAAI`、`graphRoles: ["EMPLOYEE"]`，`ADMIN` 保守维持 BizKit GraphQL 直至实机验活）与 `cancelBmInvite`（`v19.0`、`POST`、`method=delete`、`EAAB`）；清理全配置 8 处 `fallbackTokens` 与 `bm-session-transport.mjs` 默认回退中的失效 `EAAG`；`removeBmAdAccount`（M1）与 `removeBmMember`（M4）保持 BizKit GraphQL 未动。
  - 更新 `extension/features/bm-workbench.mjs`（`reviewBmInvite` 对非 `graphRoles` 角色强制校验 `roleTaskIds`，并识别 `PENDING_INTEGRITY_REVIEW` 有效待审核态）、新增全链回归单测 `tests/v22-tier1-graph-migration.test.mjs`（5 个测试切片），同步修订 `docs/adr/0009-anti-docid-rot-and-in-extension-closure.md`、`docs/META-PROTOCOL-REFERENCE.md` 与 `docs/HANDOFF-V2-ARCHITECTURE.md`。严格严守板块一边界，`ui-src/` 与 `extension/ui-dist/` 零改动。
- 2026-12-12: **独立 `dsh` 冷审与门禁闭环**：
  - **第 1 轮 `dsh --profile headless` 冷审**：检出 2 项阻塞点——① `constants.graphRoles` 缺失或畸形时传输层/预检存在 fail-open 风险；② `docs/META-PROTOCOL-REFERENCE.md` §6.2 M2 回查信号未列出 `PENDING_INTEGRITY_REVIEW` 及 `docs/HANDOFF-V2-ARCHITECTURE.md` `BM_SESSION_OPERATIONS` 计数陈旧（`13` → `15`）。均已逐项修复并补齐 Slice 5 回归单测。
  - **全量门禁复验**：`node scripts/check.mjs` 退出码 `0`（5 项静态门禁 `findings: 0`；524/524 单元测试 PASS；9/9 Chrome 隔离 QA PASS，观测窗口 HTTP(S) 请求 0，脚本错误 0）。
  - **第 2 轮 `dsh --profile headless` 复审**：确认 2 项阻塞修复全部闭合，ADR-0004/0009、CODING_STANDARDS 与本票验收项无剩余阻塞违例，签发 **`VERDICT: PASS`**（附 2 项非阻塞后续观察：`HANDOFF-V2-ARCHITECTURE.md:41` 既有写操作计数/说明漂移与 `meta-session-transport.mjs:536-545` 遗留 `verifyIdentity` EAAG 兜底）。
  - 同会话已执行 `/retro` 沉淀防回归改进候选并向用户汇报。
