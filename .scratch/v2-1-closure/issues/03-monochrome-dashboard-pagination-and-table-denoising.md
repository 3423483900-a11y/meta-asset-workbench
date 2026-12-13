# 03 纯黑白灰去工程化仪表盘、账户权限折叠与 20/30/50 分页

Status: ready-for-agent

## 范围与目标

落地 [ADR-0010](../../../docs/adr/0010-monochrome-product-shell-and-scoped-ops-records.md) 视觉与表格降噪规范：

1. **纯黑白灰与去工程化仪表盘**：
   - `workbench.mjs` 默认启动模式锁定 `'live'`；从 `workbench.html` / `workbench.mjs` 界面彻底移除「真实/测试模式切换」「生效通道」「脱敏诊断 JSON 预览面板」及所有研发枚举；保留非 UI 自动化接缝 `globalThis.__WB_QA__` 供隔离 Chrome QA 注入/切换离线夹具；
   - 首页重塑为纯黑白灰三段式：身份状态栏（姓名、可复制 UID、健康状态、「刷新身份」+ 角落低调排障日志导出链）+ 三大资产入口卡 + 按需显隐活跃任务区（无活跃任务时零横幅）；
   - 全局拒绝彩色装饰、不用首字母头像、角色与状态一律采用纯中文无徽章文本。
2. **账户权限最高等级折叠**：新建深模块 `extension/features/role-hierarchy.mjs`，按 `管理员 (ADMIN) > 开发者 (DEVELOPER) > 财务或广告专员 (FINANCE_EDITOR 等) > 普通成员 (EMPLOYEE)` 仅输出唯一最高中文等级，BM 管理与像素管理列名统一改为 **`账户权限`**。
3. **视图底部分页与三表极简列**：
   - 新建深模块 `extension/ui/table-pagination.mjs`，统一提供固定底部分页栏（默认 `20` 条/页，固定 `20 / 30 / 50` 三档，支持「全选本页 / 全选全部」）；
   - BM 表 4 列（`[选框] | BM 名称 / ID | 账户权限 | 认证状态`）、主页表 4 列（`[选框] | 主页名称 / ID | 归属 BM | 投放资格`）、像素表 5 列（`[选框] | 像素名称 / ID | 关联 BM | 账户权限 | 核验状态`）；移除顶部「完整分页」横幅与冗余独立 ID/创建 BM 列，名称+ID 采用双行可复制设计。
4. 新增单元测试 `tests/v21-monochrome-shell-pagination-and-roles.test.mjs`。

## 验收命令

- `node scripts/check.mjs --unit-only` 退出码 `0`

## Comments

- **2026-12-08 (Wave 2)**：已完成纯黑白灰去工程化仪表盘、账户权限最高等级折叠与 `20/30/50` 底部分页栏落地。
  - 新增深模块 `extension/features/role-hierarchy.mjs`（`管理员 > 开发者 > 财务或广告专员 > 普通成员` 折叠与 BM 认证状态归一化）与 `extension/ui/table-pagination.mjs`（固定 `20/30/50` 分页栏与全选本页/全选全部）。
  - 更新 `extension/workbench.html`、`extension/workbench.mjs`、`extension/shell.css`、`extension/ui/flows.css`：默认锁定 `'live'` 模式，移除界面工程控件，保留非 UI `globalThis.__WB_QA__` 接缝，重塑三段式纯黑白灰首页。
  - 更新 `extension/features/bm-management.mjs`（4 列）、`extension/features/page-management.mjs`（4 列）与 `extension/features/pixel-management.mjs`（5 列，移除独立「创建 BM」列），统一双行可复制名称/ID 与纯文本状态，隐藏顶部常驻「完整分页」横幅。
  - 新增单测 `tests/v21-monochrome-shell-pagination-and-roles.test.mjs` 并同步更新受影响测试，待跑通 `node scripts/check.mjs --unit-only`。
