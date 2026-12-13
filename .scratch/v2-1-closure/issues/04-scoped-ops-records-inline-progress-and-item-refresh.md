# 04 就地执行结果、三模块切割操作记录与单条刷新重试

Status: ready-for-agent

## 范围与目标

1. **抽屉内就地执行反馈**：新建深模块 `extension/ui/inline-execution.mjs`，在 BM / 主页 / 像素各操作抽屉提交后直接在当前抽屉平滑切换为实时执行进度与结果明细面板（带 `全部 / 成功 / 失败 / 待核验` 筛选标签），不再强关原抽屉再弹出全局历史大抽屉。
2. **废除主页窄抽屉独立审计表**：移除 `page-management.mjs` 中挤成一字一行竖排的「权限变更记录」窄表（底层 `page.audit.v1` 存储接口可保留兼容或统一并入操作记录）。
3. **三模块切割与跨会话清爽视图**：重构 `extension/ui/ops-drawer.mjs`：
   - 按 `BM 管理` / `主页管理` / `像素管理` 三模块独立分栏切割（在哪个业务页打开默认定位到哪个模块）；
   - 每次新开工作台会话时，主视图**仅展示「本次会话新建任务 + 尚未跑完的暂停待处理任务」**；上一次会话已完结的批次自动退居底部默认折叠的 24 小时「近期归档」（超时自动淘汰，支持一键清空）。
4. **单条实时刷新与失败重试**：在 `batch-queue.mjs` 与 `ops-drawer.mjs` 新增单条 `recheckItem`（`↻ 刷新` 向 Meta 实时只读回查该项最新状态并就地更新）及 `retryFailedItem`（经刷新确认未生效的 `失败` 项支持单条重试补发）。
5. 新增单元测试 `tests/v21-scoped-ops-and-item-refresh.test.mjs`。

## 验收命令

- `node scripts/check.mjs --unit-only` 退出码 `0`

## Comments

- **2026-12-08 (Wave 2)**：已完成抽屉内就地执行视图、三模块切割操作记录、跨会话 24h 归档与单条刷新重试落地。
  - 新增深模块 `extension/ui/inline-execution.mjs`：BM / 主页 / 像素操作抽屉提交后直接在当前抽屉内切换为实时执行进度与结果明细视图（含 `全部 / 成功 / 失败 / 待核验` 筛选标签与计数）。
  - 废除 `extension/features/page-management.mjs` 窄抽屉独立「权限变更记录」表格，底层 `listAuditLogs` / `clearAuditLogs` 保留兼容。
  - 重构 `extension/ui/ops-drawer.mjs`、`extension/batch-queue.mjs` 与 `extension/batch-persistence.mjs`：按 `BM 管理 / 主页管理 / 像素管理` 三模块独立分栏；新会话主视图仅展示本次会话任务与未完结暂停批次，历史完结批次折叠进 24 小时可清空「近期归档」；新增单条 `recheckItem`（`↻ 刷新`）与 `retryFailedItem`（`重试`）。
  - 新增单测 `tests/v21-scoped-ops-and-item-refresh.test.mjs` 并同步更新受影响测试，待跑通 `node scripts/check.mjs --unit-only`。
