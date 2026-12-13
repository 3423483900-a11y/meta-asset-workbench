# 07 Chrome 隔离 QA 全量对齐、交接文档更新与全绿门禁收口

Status: done

## 范围与目标

1. 更新 `qa/workbench-actions.mjs` 及受影响的 `qa/chrome-*.mjs`（适配去工程化后的 `__WB_QA__` 离线夹具控制接缝、纯黑白灰三表极简列、`20/30/50` 分页栏、三模块切割操作记录、单条刷新及三大新增闭环流程），保持零外网请求、零脚本错误断言。
2. 同步更新 `docs/HANDOFF-V2-ARCHITECTURE.md`（登记 V2.1 新增深模块、存储键 `meta.workbench.contract-overrides.v1` 与全量验收结果）及 `README.md`。
3. 在仓库根目录执行完整门禁 `node scripts/check.mjs`（含 5 类静态扫描 + 全量单元测试 + 全部 9 组 Chrome 隔离 QA）并确认退出码 `0`。

## 验收命令

- `node scripts/check.mjs`（`BypassSandbox: true`）退出码 `0`

## Comments

### Wave 4 实施与全量门禁验收摘要（2026-12-08）

1. **Chrome 隔离 QA 辅助与全部 9 组脚本对齐**：
   - 更新 `qa/workbench-actions.mjs`：`identity()` 切换至 `globalThis.__WB_QA__.setEnvironment()` 非 UI 接缝；新增 `inlineRow()` 与 `readDiagnosticsJson()`；对齐 `switchBmAddPageMode()` 与 `switchPageAuthTab()`。
   - 更新 `qa/chrome-smoke.mjs`、`qa/chrome-share.mjs`、`qa/chrome-accept.mjs`、`qa/chrome-assign.mjs`、`qa/chrome-bm.mjs`、`qa/chrome-page.mjs`、`qa/chrome-bm-add-page.mjs`，与 `qa/chrome-queue.mjs`、`qa/chrome-lookup.mjs` 共同完成 V2.1 全量交互、极简列、`20/30/50` 分页栏、抽屉内就地执行、`↻ 刷新`、及三大闭环能力（BM 增加广告账户、主页移除合作 BM、像素一键接收）验证。
2. **QA 实测过程中发现并修复的生产代码缺陷**：
   - `extension/features/page-management.contracts.json` 补齐 `removePagePartnerBm` 契约声明；`extension/features/bm-management.contracts.json` 补齐 `requestBmAdAccountAccess` 与 `claimBmAdAccount` 契约声明。
   - `extension/features/page-workbench.mjs` 修复 `adminRemovalController` 的 `reauthWithPassword` 仅检查 `reauthSuccess` 而忽略 `reauthIsSuccessful` 的回执字段不匹配问题。
   - `extension/features/bm-add-ad-account.mjs` 修复首次 `review()` 未提前 `ensureQueue` + `await queue.ready` 导致首次提交 `queue.start()` 误报锁未就绪的问题。
3. **交接与使用文档同步**：
   - 已更新 `docs/HANDOFF-V2-ARCHITECTURE.md`、`README.md`、`qa/README.md`，完整登记 V2.1 架构演进、新增深模块、存储键 `meta.workbench.contract-overrides.v1` 及全量门禁结果。
4. **全量门禁实测结果**：
   - 执行 `node scripts/check.mjs` 退出码 `0`（总耗时 `102826 ms`）：5 项静态门禁扫描全部 `findings: 0`；全量 `527` 项单元测试 `fail 0 / skip 0 / cancelled 0`；全部 9 组 Chrome 隔离 QA 均退出码 `0` 且 `HTTP(S) 请求 0，脚本错误 0`。
