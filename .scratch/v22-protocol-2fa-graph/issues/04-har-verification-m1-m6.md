Status: done
Track: Phase B · 阶段 0 真机 HAR 验活
Blocked by: None (can start in parallel with Phase A)

# 04: 阶段 0 最小真机 HAR 验活（M0–M6 实测与脱敏归档）

**What to build:**
按 [docs/agents/live-capture-playbook.md](../../../docs/agents/live-capture-playbook.md) 与 [docs/META-PROTOCOL-REFERENCE.md §6.2](../../../docs/META-PROTOCOL-REFERENCE.md)，在独立测试实例窗口 A（CDP `127.0.0.1:9222`）及操作员授权的白名单测试 BM 与可控测试邮箱上，完成阶段 0 最小真机验活，严守零真实 ID / 零凭证落盘与不触碰真实广告账户/真实管理员红线。

## Checklist
- [x] **M0（E8 & 票 02 `/latest/settings/` EAAG 复核）**：
  - `session-provider.mjs` `getWebSession`（指定主机+模块参数 `www.facebook.com/ajax/bootloader-endpoint/?modules=AdsCanvasComposerDialog.react&__a=1`，区别于 v2 E8 所测泛化 `business.facebook.com/ajax/bootloader-endpoint/` 预加载）：**现网实测 `ok: true`**，正常提取 `EAAI`、`fb_dtsg`、`lsd`；
  - `getEaabToken`：**现网实测 `ok: true`**，正常提取 `EAAB`；
  - `/latest/settings/?business_id={bm_exec}`：`getBusinessSettingsSession` 返回 **`ok: true`**（`hasFbDtsg: true`、`hasLsd: true`、`hasEaag: false`）；`getEaagToken` 返回 **`AUTH_MISSING`**。实锤 `/latest/settings/` 不再内嵌 `EAAG`，与 v2 E2 一致，常规业务不应依赖 `EAAG`。
- [ ] **M1（`removeBmAdAccount`）——按安全红线暂缓破坏性实测**：白名单可执行 BM `{bm_exec}` 仅存 7 个真实共享广告账户，无专用可销毁测试共享账户；严守 `live-capture-playbook.md §5` 不触碰真实广告账户红线，暂不执行删除，票 05 维持现网 BizKit 路径直至具备可删测试对象。
- [x] **M2（`inviteBmMember`）——`EMPLOYEE` 正例现网实锤通过（零 `2136001` 触发）**：
  - 请求：`POST https://graph.facebook.com/v25.0/{bm_exec}/business_users`（form: `email={email}&role=EMPLOYEE&access_token=@EAAI@`）；
  - 响应：HTTP `200`，`error: null`，返回纯数字邀请 `id`（顶层键 `["id", "__fb_trace_id__", "__www_request_id__"]`）；
  - 写后回查：`GET https://graph.facebook.com/v25.0/{bm_exec}/pending_users?fields=id,role,email,status&limit=20&access_token=@EAAB@` → HTTP `200`，精确命中 `{email}`，回查 `id === 创建 id`，`role === "EMPLOYEE"`，且观测到真实状态值 `status === "PENDING_INTEGRITY_REVIEW"`（迁移实现须将其视为待审批/待生效态，不可误判失败）；
  - **诚实边界**：本轮仅实测 `role=EMPLOYEE` 成功路径，**未实测 `role=ADMIN` 及 `100/1752206` 拒绝码**（后两者仍属静态参考，见票 05 处置边界）。
- [x] **M3（`cancelBmInvite`）——现网实锤通过（零 `2136001` 触发，环境已 100% 复原）**：
  - 请求：`POST https://graph.facebook.com/v19.0/{pending_invite_id}`（form: `method=delete&access_token=@EAAB@`），目标为 M2 刚创建的测试邀请；
  - 响应：HTTP `200`，`error: null`，`success: true`（顶层键 `["success", "__fb_trace_id__", "__www_request_id__"]`）；
  - 写后回查：`GET /v25.0/{bm_exec}/pending_users` → HTTP `200`，`pendingCount: 0`，测试邮箱邀请已彻底移除。
- [ ] **M4（`removeBmMember`）——按安全红线暂缓破坏性实测**：白名单可执行 BM `{bm_exec}` 仅存 3 个真实 `ADMIN` 成员，无专用可删测试成员；暂不执行破坏性移除，票 05 维持现网 BizKit（含双人审批流）路径直至具备可删测试成员。
- [x] **M5（`shared_agencies` 读侧正反例均实锤）**：
  - `GET https://graph.facebook.com/v25.0/{pixel_id}?fields=id,name,owner_business{id,name}&access_token=@EAAB@` → HTTP `200`，`hasOwnerBusiness: true`，`error: null`；
  - `GET https://graph.facebook.com/v25.0/{pixel_id}/shared_agencies?fields=id,name&limit=100&access_token=@EAAB@` → 正例（1 项，`sampleKeys: ["id", "name"]`，`hasPaging: true`）与空例（0 项，`hasDataArray: true`，`hasPaging: false`）均 HTTP `200`、`error: null`。注：该边仅返回合作方 BM `{id, name}`，不含细粒度权限任务与待接受协议态，故仅可作为高速辅助/只读线索，不可替代 ADR-0005 严互证。
- [x] **M6（`assetFilters` 7 态枚举对比实测）**：
  - 现网 `28742733598710547`（`BizKitSettingsBusinessAssetsListPaginationQuery`）在 `{bm_exec}` 与 `{bm_target}` 下对比 `assetFilters: {}` 与 7 项 `ad_account_statuses`：全部 HTTP `200`、`extensions.is_final === true`、`errors: []`、`lineCount: 1`，`edgeCount` 完全一致（`1 vs 1`、`2 vs 2`），`assetTypesSeen: ["EVENTS_DATASET_NEW"]`。注：样本为低基数（1–2 条资产）正常测试 BM，暂未观测到高风险状态差异，保守维持现有 `assetFilters: {}` 基线。

## Sanitization & Cleanup Verification
- [x] 临时 CDP 抓包脚本已永久删除，仓库内零原始 HAR / 转储文件。
- [x] 所有真实账号、BM、像素、邀请 ID、测试邮箱与令牌均已 100% 替换为占位符。
- [x] `node scripts/check.mjs --static-only` 全绿确认。
- [x] 完成本轮 `dsh`（`--profile headless`）独立冷审验证并将结论记入 `## Comments`。

## Comments
- 2026-12-11: 由 `/btw` 规划支线创建；所有回填记录必须 100% 脱敏（严禁写入真实账号/BM/像素 ID 或凭证）。
- 2026-12-12: 在独立测试实例窗口 A（CDP `127.0.0.1:9222`）完成 M0、M2（`EMPLOYEE`）、M3、M5、M6 真机验活（全程零 `2136001` 触发，M2→M3 闭环已 100% 复原清理，临时脚本已永久删除）；M1/M4 因白名单 BM 内无专用可销毁测试广告账户/测试成员，严格按安全红线暂缓。
- 2026-12-12: 首轮 `dsh.cmd --profile headless` 独立冷审结果：**脱敏检查 PASS**（零真实凭证/ID/邮箱泄漏），同时指出 5 项严谨度与可行性修正点并已逐项闭环：① 同步修订 `META-PROTOCOL-REFERENCE.md` E8 与本票 M0，按主机与模块参数（`www` `AdsCanvasComposerDialog.react` vs `business` 泛化预加载）消除口径矛盾；② 本票 M2/M6 显式声明仅实测 `EMPLOYEE` 与低基数测试 BM，不再越界宣称已验活 `ADMIN` 或 `100/1752206`；③ 在 `handoff-plan.md` 与票 05 中显式纳入 `extension/contract-adapter.mjs`（补齐 `cancelBmInvite` 的 `strategy: 'graph'` 准入）与 Browser Session 专属 `graph.facebook.com` + `POST method=delete` 传输辅助层（严禁复用 `graph-transport.mjs`）；④ 清理 `FBSPIDER-REA-REPORT-v2.md` 中的本机路径用户名。
- 2026-12-12: 次轮 `dsh.cmd --profile headless` 独立冷审复核全部 4 项维度（脱敏合规、E8 vs M0 一致性、票 04 证据诚实度与闭环记录、票 05 契约/双通道/板块一边界）全部通过，终审结论 **`VERDICT: PASS`**（另依非阻塞建议在票 05 明确要求按 `CODING_STANDARDS.md §1.3` 拆出独立深模块，避免继续向 3,500+ 行 `bm-session-transport.mjs` 追加）。
