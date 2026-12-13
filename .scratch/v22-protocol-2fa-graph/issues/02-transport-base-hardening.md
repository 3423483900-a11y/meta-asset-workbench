Status: done
Track: 板块一（传输层与安全基座）
Blocked by: None (can start immediately)

# 02: 传输底座加固（is_final 终态校验、去 302 直连与 graph.facebook.com DNR 规则）

**What to build:**
落地 [docs/META-PROTOCOL-REFERENCE.md](../../../docs/META-PROTOCOL-REFERENCE.md) 中已确认的协议硬规则（R5/R8）及后续 Tier 1 Graph 迁移的共同底座，同时顺手收口三张工作台重复的 `parseNumericIdList` 工具函数。

## Scope
1. **`@defer` 末片 `extensions.is_final` 合并与写回执校验**：
   - 在 `extension/transports/session-base.mjs` 的 `parseJsonBody()` 合并多段 NDJSON `@defer` 分片时，同步以末片 `extensions` 更新 `root.extensions`；
   - 在 BizKit 写操作响应判定中，若观测到 `extensions.is_final === false`，一律保守判定为 `RESULT_UNKNOWN`（「结果待核验」），严禁误判成功。
2. **消除老版 `/settings/` 302 重定向**：
   - 将 `extension/session-provider.mjs` 中的 `BIZ_SETTINGS_URL` / `EAAG_ENDPOINT` 从已全局 302 的 `https://business.facebook.com/settings/` 切至 `https://business.facebook.com/latest/settings/`（保持同源校验与既有提取逻辑回归全绿）。
3. **补齐 `graph.facebook.com` DNR 动态请求头规则**：
   - 在 `extension/net-rules.mjs` 中为 `||graph.facebook.com/` 增补 scoped DNR 规则（`Origin/Referer: https://www.facebook.com`、`Sec-Fetch-Site: same-site`、`initiatorDomains: [extensionId]`），同步更新 `qa/chrome-smoke.mjs` 及相关单测中对 DNR 规则数的断言（如涉及）。
4. **收口共享 `parseNumericIdList`**：
   - 抽取三张工作台（`bm-workbench.mjs`、`page-workbench.mjs`、`pixel-workbench.mjs`）重复的数字 ID 解析逻辑为共享工具，支持换行/逗号/分号/空白分隔、去重与统计输出，保持既有导出兼容。

## Acceptance criteria
- [x] `parseJsonBody()` 正确保留末片 `extensions.is_final`；`extensions.is_final === false` 的 BizKit 写回执保守落入 `RESULT_UNKNOWN` 并有单测覆盖。
- [x] `session-provider.mjs` 直连 `/latest/settings/`，不触发多余 302，既有会话提取单测全过。
- [x] `net-rules.mjs` 完整注册包含 `graph.facebook.com` 在内的 DNR 动态头规则且严格限定 `initiatorDomains: [extensionId]`。
- [x] `node scripts/check.mjs`（含静态门禁、全量单测与 9 组 Chrome QA）退出码 `0`。
- [x] 完成后执行一轮 `dsh`（`--profile headless`）独立冷审验证并将结论记入 `## Comments`。

## Comments
- 2026-12-11: 由 `/btw` 规划支线创建并推送至板块一主对话。
- 2026-12-11: 完成 TDD 实施与 Standards + Spec 双轴自审修复：`session-base.mjs` `parseJsonBody()` 合并分片 `extensions`；`bm-session-transport.mjs`、`page-session-transport.mjs`、`two-step-verification.mjs`、`meta-session-transport.mjs`（`sharePixel`）补齐 `extensions.is_final === false` 保守阻断与 `body.data.errors` 聚合；`session-provider.mjs` 切至 `/latest/settings/`；`net-rules.mjs` 新增规则 `1005`（`||graph.facebook.com/`）并更新 `qa/chrome-smoke.mjs` 与单测；抽取 `extension/features/id-list.mjs` 共享 `parseNumericIdList`（含 `duplicateCount`/`totalTokens`）。
- 2026-12-11: 全量门禁 `node scripts/check.mjs` 通过（exit 0，5 项静态扫描 `findings: 0`、全量单测通过、9/9 离线 Chrome QA `HTTP(S) 请求 0，脚本错误 0`）。
- 2026-12-11: 完成 `dsh.cmd --profile headless` 独立冷审验证：代码层 4 个切片零阻塞缺陷（原判定 CONDITIONAL_PASS 仅因 dsh 沙盒内无法起 shell 跑门禁及票面未记结论）；本机已实跑全量 `node scripts/check.mjs` 退出码 `0` 且补齐结论，满足收口条件；另依冷审提示，`/latest/settings/` 现网 EAAG 提取将在票 04 真机 HAR 中复验。
