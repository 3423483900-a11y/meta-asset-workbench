Status: done
Blocked by: 01, 02

# 03: 完成主页管理与像素管理全量视图及右侧并排分栏迁移

**What to build:** 沿用 Ticket 01 与 Ticket 02 的官方 `shadcn/ui` 现成组件栈、Apple HIG 桌面三栏分栏与零解释性注释小字规范，完成「主页管理」与「像素管理」两个核心资产工作区的全量视图迁移：包括单行顶栏、`Popover` 范围更新、极简留白态（`未加载数据` + `更新`）、恒宽零位移工具栏、高密度 `@tanstack/react-table` 与 `20/30/50` 分页，以及右侧无遮罩并排业务分栏（主页批量授权与四段管理员名册双页签含 `#PWD_BROWSER:5` 密码重验与移除确认；像素跨 BM 分享、待接受协议核验一键接收、广告账户分配与分享查询）。

**Blocked by:** 01, 02

- [x] 主页管理工作区完整迁移至官方 `shadcn/ui` 组件栈，支持主页列表、批量授权（含受控「记住密码」例外与清除）、四段管理员名册与破坏性移除 `AlertDialog`
- [x] 像素管理工作区完整迁移至官方 `shadcn/ui` 组件栈，支持像素列表、跨 BM 分享、待接受协议核验与一键接收、广告账户分配与分享查询
- [x] 全站达成 100% 开源现成组件化与零副标题、零解释性注释小字，保留全部自动化接缝与稳定 `#id`，零废弃黑名单 ID 回流
- [x] `npm run build:ui` 产物零外网请求，冻结核心 `git diff` 为空，通过全页暗黑对比度与纯键盘操作复核

## Comments

- **2026-12-10 验收签收**：
  - 交付组件：`PageInspectorFlows.tsx`（批量授权 + 4 段管理员名册 + 自身/归属 BM 保护 + 密码提交前清空 + 破坏性 `AlertDialog`）、`PixelInspectorFlows.tsx`（跨 BM 分享含多 BM 拆分与暂停批次目标修正 + 待接受核验一键接收 + 广告账户分配 + 分享查询与资产反查），`tabs.tsx` 补齐程序 `.click()` 兼容。
  - 无障碍与焦点安全：全站焦点指示器 `--ring` 提升至 `rgba(255,255,255,0.72)`（`≥ 3:1`），行内图标与复选框热区 `≥ 20×20px`，三张主表补齐搜索 `aria-label` 与表头 `aria-sort`，`pixelCorrection` 在关闭/切导航/切队列全路径彻底清理。
  - 实机与门禁：`npm run build:ui` 退出码 `0`、`node scripts/check.mjs --unit-only` 全绿（5 项静态门禁 `findings: 0`，527/527 单测通过）、Chrome MV3 实机跑通主页与像素全链路（`HTTP(S) 请求 0，脚本错误 0`）、11 个冻结核心模块 0 改动。
  - `dsh --profile headless` 独立冷审 #3 / #3B 复审结论：`VERDICT: PASS`。
