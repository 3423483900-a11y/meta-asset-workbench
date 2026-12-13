Status: done
Blocked by: 02, 03

# 04: 清退旧手写样式与 DOM 视图、升级 happy-dom 单测并跑通全量门禁收口

**What to build:** 在 Contract 收口阶段清退已被 `ui-src/` 取代的旧手写样式表与原生 DOM 视图拼装代码（保留 `extension/ui/ops-drawer.mjs` 中 `createOpsQueueAggregator`、`OPS_MODULES`、`resolveModuleForKind` 纯逻辑导出以保障核心单测零改动常绿），将 25 套基于假 DOM/`MockElement` 的视图单测升级为基于 `happy-dom` 的真实 React 组件行为测试，并按迁移清单同步 9 组离线隔离 Chrome QA 的旧断言（留白文案、已删折叠风险框、`#nav-task-queue` 槽位与右分栏统一选择器），最终跑通全量静态门禁、单元测试与 Chrome QA 收口封版。

**Blocked by:** 02, 03

- [x] 清退 `extension/shell.css`、`extension/ui/flows.css`、`extension/ui/controls.js` 及不再使用的旧原生 DOM 视图拼装代码，保留 `createOpsQueueAggregator` / `OPS_MODULES` / `resolveModuleForKind` 纯逻辑导出
- [x] 39 套冻结核心与静态门禁单测 0 改动全绿；25 套视图单测升级为 `happy-dom` 真实 React 组件行为测试并全部通过
- [x] 同步 9 组离线 Chrome QA 中受已确认需求变更影响的旧断言，全量满足 `HTTP(S) 请求 0，脚本错误 0`
- [x] 冻结核心模块 `git diff` 为空，`extension/ui-dist/` 与 `ui-src/` 同步无漂移，`node scripts/check.mjs` 全量门禁退出码 `0`

## Comments

- **2026-12-10 验收签收**：
  - Contract 清退：已彻底删除 `extension/shell.css`、`extension/ui/flows.css`、`extension/ui/controls.js`、`extension/ui/inline-execution.mjs`、`extension/ui/table-pagination.mjs`、`extension/ui/verification-drawer.mjs`、`extension/workbench.mjs`；`extension/ui/ops-drawer.mjs` 仅保留纯非 DOM `OPS_MODULES` / `resolveModuleForKind` / `createOpsQueueAggregator`；7 个 `extension/features/*` 入口瘦身为纯非 DOM 描述符；`extension/workbench.html` 收口为极简 `<div id="root"></div>`；全仓 `ui-src/src` 与 `extension/` 零原生 `<details>`。
  - 测试升级：安装根目录 `happy-dom` 并建立 `tests/helpers/happy-dom-workbench.mjs`，升级 25 套视图单测为真实 React 渲染行为测试。
  - 全量统一门禁（`node scripts/check.mjs`）：`exit=0`（总耗时 `119,587 ms`，失败项 `0`）——5 项静态门禁 `findings: 0`、64 套单测 `509/509 PASS`、全部 9 组离线隔离 Chrome MV3 QA `9/9 PASS` 且均输出 `HTTP(S) 请求 0，脚本错误 0`。
  - 冻结核心完整性：11 组冻结核心（21 个文件）SHA256 哈希与基线 `21/21 identical`（0 字节改动）。
  - `dsh --profile headless` 独立终审 #4 结论：`VERDICT: PASS`。
