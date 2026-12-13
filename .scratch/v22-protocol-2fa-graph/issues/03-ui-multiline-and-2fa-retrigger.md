Status: done
Track: 板块二（React + shadcn/ui 视图层）
Blocked by: None (2FA 重新触发按钮与板块一 01 号票对齐无头接口后联调)

# 03: UI 升级多行换行输入与任务队列 2FA 重新触发入口

**What to build:**
在不触碰底层无头控制器核心的前提下，升级 BM / 主页 / 像素资产拉取浮层的指定 ID 输入为多行换行输入，并完善任务队列抽屉的插件内 2FA 体验。

## Scope
1. **5 处「按 ID 指定」输入框改为多行 `<Textarea>`**：
   - `ui-src/src/components/BmManagementView.tsx`：`#bm-update-bm-ids`
   - `ui-src/src/components/PageManagementView.tsx`：`#page-update-page-ids`、`#page-update-bm-ids`
   - `ui-src/src/components/PixelManagementView.tsx`：像素 ID、BM ID 两个输入框
   - 占位文案统一为「每行或逗号分隔一个 ID」，支持多行粘贴、`Ctrl/Cmd + Enter` 提交及去重后数量提示（严守 [ADR-0011](../../../docs/adr/0011-shadcn-offline-view-layer-and-zero-explanatory-copy.md) 零解释性说明文案红线）。
2. **任务队列（`TaskQueuePanel.tsx`）2FA 交互收口**：
   - 批次因 `SECURITY_CHALLENGE` 暂停且内存 `activeChallenge` 已过期/丢失时，展示「重新获取验证码」按钮，调用板块一 `01` 号票提供的重触发接口直接拉起 `TwoStepVerificationDialog`；
   - 保持 `SafeLinkedText` 白名单域名校验，仅在不可替代降级（Passkey / CAPTCHA / Checkpoint / 错 3 次锁定）场景呈现原生页锚点。

## Acceptance criteria
- [x] BM / 主页 / 像素三张资产页的「按 ID 指定」均支持直接回车换行或粘贴多行 ID 列表完成拉取，且与 `parseNumericIdList` 行为一致。
- [x] `TaskQueuePanel` 在 2FA 挑战过期/重开场景下可一键重新拉起插件内验证码弹窗，不再出现仅有原生链接无验证按钮的断头路。
- [x] 重新编译离线产物至 `extension/ui-dist/`，运行全量 `node scripts/check.mjs`（含 9 组 Chrome QA）退出码 `0`。
- [x] 完成后执行一轮 `dsh`（`--profile headless`）独立冷审验证并将结论记入 `## Comments`。

## Comments
- 2026-12-11: 由 `/btw` 规划支线创建，交由板块二 UI 对话并行推进。
- 2026-12-11 板块二验收签收：
  - **改动范围（严守板块二物理边界，零触碰 `extension/**/*.mjs` / `tests/` / `qa/`）**：新增 `ui-src/src/components/IdListScopeTextarea.tsx`、`ui-src/src/lib/two-step-retrigger.ts`，更新 `BmManagementView.tsx`、`PageManagementView.tsx`、`PixelManagementView.tsx`、`TaskQueuePanel.tsx`、`InlineExecutionPanel.tsx`、`RightInspectorPane.tsx`、`App.tsx`、`useWorkbenchRuntime.ts`、`ext-bridge.ts`、`extension.d.ts` 及离线编译产物 `extension/ui-dist/workbench.{js,css}`。
  - **多行输入升级**：5 处指定 ID 输入框全部迁移为官方 shadcn `<Textarea>`，统一占位文案「每行或逗号分隔一个 ID」，支持回车换行、`Ctrl/Cmd + Enter` 提交，直接复用 `parseNumericIdList` 输出去重计数与无效项提示（常驻 `aria-live="polite"` + `aria-describedby`），零解释性小字。
  - **2FA 重触发联调收口**：精确对齐板块一 01 号票合入的无头契约 `opsQueue.retriggerChallenge(batchId: string)` / `entry.onRetriggerChallenge(batchId: string)` 及 `fallbackNativeUrl` 字段；`TaskQueuePanel` 与 `InlineExecutionPanel` 在 `SECURITY_CHALLENGE` 暂停且无内存挑战时展示「重新获取验证码」（`data-action="retrigger-two-step"`），通过 `UNRECOVERABLE_CHALLENGE_RE` + `entry.challengeFallback` + `fallbackLockedBatchIds` 严格排除 Passkey/CAPTCHA/Checkpoint/错满 3 次锁定及限流/来源受限场景，保留 `SafeLinkedText` 白名单外链与「恢复批次」按钮。
  - **门禁与实机验证**：`npm run build:ui` 退出 `0`；Chrome MV3 专项实机验证 5 处 `<Textarea>` 多行粘贴/`Ctrl+Enter` 与队列重触发入口通过（`HTTP(S) 请求 0，脚本错误 0`）；全量 `node scripts/check.mjs` 退出 `0`（总耗时 `105,171 ms`，5 项静态门禁 `findings: 0`、全量单元测试全绿、9 组隔离 Chrome QA `9/9 PASS` 且均 `HTTP(S) 请求 0，脚本错误 0`）。
  - **`dsh --profile headless` 独立冷审**：历经首轮冷审（修复锁定文案正则、`fallbackLockedBatchIds` 透传、平台限流校验与 `aria-live` 常驻）与次轮复审（精准捕获并闭环 `batchId: string` 入参及 `fallbackNativeUrl` 联调对齐），最终单点终审结论 **`VERDICT: PASS`**。
