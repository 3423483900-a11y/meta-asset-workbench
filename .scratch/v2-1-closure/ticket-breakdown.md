# V2.1 全闭环重塑任务清单与分波次顺序

本清单对应 [V2.1 规格说明](spec.md)。所有模块改动严格遵守 [CODING_STANDARDS.md](../../CODING_STANDARDS.md) 深模块拆分红线（严禁向超 1,500 行的旧文件继续堆砌新功能）。

| 波次 | 编号 | 任务 | 直接前置 | 核心交付物 | 状态 |
| --- | --- | --- | --- | --- | --- |
| Wave 1 | 01 | [三层抗 doc_id 腐烂自愈、覆盖存储与 BM 邀请 Graph 减面](issues/01-docid-self-heal-and-override-store.md) | 无 | `extension/transports/docid-self-heal.mjs`、`contract-adapter.mjs`、`bm-session-transport.mjs`、`tests/v21-docid-self-heal.test.mjs` | 已放行（`512/512` 单测全绿） |
| Wave 1 | 02 | [`2136001` 只读隔离、脱敏报错、无缝验码与授权权限极简](issues/02-in-drawer-2fa-closure-and-permission-simplification.md) | 01 | `session.mjs`、`session-base.mjs`、`bm-management.mjs`、`bm-workbench.mjs`、`page-management.mjs`、`tests/v21-seamless-2fa-and-permissions.test.mjs` | 已放行（`512/512` 单测全绿） |
| Wave 2 | 03 | [纯黑白灰去工程化仪表盘、账户权限折叠与 20/30/50 分页](issues/03-monochrome-dashboard-pagination-and-table-denoising.md) | 02 | `extension/features/role-hierarchy.mjs`、`extension/ui/table-pagination.mjs`、`workbench.html` / `workbench.mjs` / `shell.css`、三页表格重构、`tests/v21-monochrome-shell-pagination-and-roles.test.mjs` | 已放行（`519/519` 单测全绿） |
| Wave 2 | 04 | [就地执行结果、三模块切割操作记录与单条刷新重试](issues/04-scoped-ops-records-inline-progress-and-item-refresh.md) | 03 | `extension/ui/inline-execution.mjs`、`ops-drawer.mjs`、`batch-queue.mjs`、废除主页窄审计表、`tests/v21-scoped-ops-and-item-refresh.test.mjs` | 已放行（`519/519` 单测全绿） |
| Wave 3 | 05 | [BM 增加广告账户与公共主页移除个人管理员/合作 BM 闭环](issues/05-bm-add-ad-account-and-page-admin-removal.md) | 01–04 | `extension/transports/bm-ad-account-write-transport.mjs`、`extension/features/bm-add-ad-account.mjs`、`extension/transports/page-admin-removal-transport.mjs`、`extension/features/page-admin-removal.mjs`、`tests/v21-bm-add-ad-account-and-page-removal.test.mjs` | 已放行（`527/527` 单测全绿） |
| Wave 3 | 06 | [像素共享插件内直接接收闭环（修订 ADR-0005）](issues/06-pixel-in-extension-accept-closure.md) | 01–04 | `extension/transports/pixel-accept-transport.mjs`、`accept-workbench.mjs`、`pixel-management.mjs`、`tests/v21-pixel-direct-accept.test.mjs` | 已放行（`527/527` 单测全绿） |
| Wave 4 | 07 | [Chrome 隔离 QA 全量对齐、交接文档更新与全绿门禁收口](issues/07-v21-chrome-qa-review-and-handoff.md) | 05、06 | `qa/workbench-actions.mjs`、`qa/chrome-*.mjs`、`docs/HANDOFF-V2-ARCHITECTURE.md`、`README.md`、全量 `node scripts/check.mjs` | 已放行（`527` 单测 + `9` 组 QA 全绿） |
