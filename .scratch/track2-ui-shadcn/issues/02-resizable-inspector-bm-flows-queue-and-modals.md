Status: done
Blocked by: 01

# 02: 落地右侧 Resizable 单槽位分栏、BM 四大业务面板、三模块任务队列与双受控居中模态

**What to build:** 在 Ticket 01 样板基座上引入官方 `shadcn/ui` `Resizable` 右侧无遮罩单槽位并排分栏（默认约 `62% : 38%`、1pt 细分割线、拖拽限宽与 `×`/`Esc` 收起），实现并发勾选快照锁定状态机（输入态实时同步左表勾选、核对态与执行态锁定 `plan`/`batchId` 快照并在左表变更时浮现「按新勾选重新核对」轻按钮）；完成 BM 四大操作面板（BM 接入、增加授权、增加资产、删除授权）与就地执行明细；完成右侧三模块「任务队列」分栏（单条刷新重试、暂停恢复与 `Collapsible` 24 小时折叠归档）；并落地 `2136001` 6–8 位人工安全验证码 `Dialog` 与破坏性移除/放弃/清空 `AlertDialog`。

**Blocked by:** 01: 初始化 ui-src 离线编译基座与左侧 Sidebar 壳层、仪表盘、BM 管理主表样板页

- [x] 右侧无遮罩单槽位 `Resizable` 分栏实现业务操作与全局任务队列互斥占用，完整满足并发勾选状态机与切主导航规则
- [x] BM 四大面板（BM 接入、增加授权、增加资产含归属认领与访问权限申请、删除授权）及就地执行明细全部在右侧分栏完成，彻底清退所有 `<details>` 折叠说明框与解释小字
- [x] 全局「任务队列」分栏按 BM 管理 / 主页管理 / 像素管理三页签切割，支持单条刷新与重试、暂停/恢复批次及默认折叠的 24 小时归档区
- [x] 落地 `#two-step-verification-dialog` 人工 6–8 位验证码 `Dialog`（纯内存 Vault 闭环、提交前清空输入）与破坏性 `AlertDialog`（左「取消」右 1–2 字具体动词、防回车误触、正文仅列目标名称与编号）
- [x] `npm run build:ui` 产物零外网请求，冻结核心 `git diff` 为空，通过无障碍与焦点安全核验

## Comments

- **2026-12-10 验收签收**：
  - 组件与构建：安装官方 `dialog` / `alert-dialog` / `tabs` / `collapsible` / `switch` 原语，交付 `InlineExecutionPanel`、`BmInspectorFlows`、`TaskQueuePanel`、`TwoStepVerificationDialog`、`DestructiveConfirmDialog` 与 `safe-meta-url` 白名单校验；`npm run build:ui` 退出码 `0`。
  - 对比度与焦点安全：破坏性红按钮 `#c62828`（`5.62:1`）/ hover `#b71c1c`（`6.57:1`）均 `≥ 4.5:1`；收起右分栏焦点归还触发锚点；实机 Chrome MV3 验证 `recheckVisible: true`、`alertState.cancelFocused: true`、`inlineExecVisible: true`、`queueCards: 1`、`HTTP(S) 请求 0，脚本错误 0`。
  - 静态门禁与单测：`node scripts/check.mjs --unit-only` 全绿（5 项静态门禁 `findings: 0`，527/527 单测通过），11 个冻结核心模块 0 改动。
  - `dsh --profile headless` 独立冷审 #2 复审结论：`VERDICT: PASS`（首轮 5 项阻断与 3 项附带细节全部闭环）。
