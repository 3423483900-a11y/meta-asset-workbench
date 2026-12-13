# 板块二 UI 重构规范与 Expand–Contract 四票派发执行蓝图

> 本文档为板块二 UI 重构的自包含主施工手册，供后续执行子 Agent 或新开独立对话直接按票领取并实施。实施前须同时遵守 [GLOSSARY.md](../../GLOSSARY.md)、[CODING_STANDARDS.md](../../CODING_STANDARDS.md)、[ADR-0010](../../docs/adr/0010-monochrome-product-shell-and-scoped-ops-records.md) 与 [ADR-0011](../../docs/adr/0011-shadcn-offline-view-layer-and-zero-explanatory-copy.md)。

---

## 1. 底层冻结核心零改动清单与自检命令

### 1.1 11 个冻结核心模块清单（100% 零改动）

已实盘核实以下 11 组核心模块零 DOM 侵入，100% 可被 React 视图层只读调用；重构全周期严禁修改其中任何一行代码：

1. `extension/transports/*`（含全部公共会话基座与各域传输器）
2. `extension/session.mjs`
3. `extension/batch-queue.mjs`
4. `extension/contract-adapter.mjs`
5. `extension/features/bm-workbench.mjs`
6. `extension/features/page-workbench.mjs`
7. `extension/features/pixel-workbench.mjs`
8. `extension/features/accept-workbench.mjs` / `assign-workbench.mjs` / `share-workbench.mjs`（全部 `extension/features/*-workbench.mjs`）
9. `extension/features/bm-add-ad-account.mjs`
10. `extension/features/page-admin-removal.mjs`
11. `extension/features/role-hierarchy.mjs`

### 1.2 `createOpsQueueAggregator` 纯逻辑保留边界

- **关键发现**：`extension/ui/ops-drawer.mjs` 中导出的纯函数 `createOpsQueueAggregator`、`OPS_MODULES`、`resolveModuleForKind` 被 3 套核心单测直接导入：
  - `tests/bm-live-unlock-contracts.test.mjs`
  - `tests/wave6-code-review-fixes.test.mjs`
  - `tests/wave7-p1-performance.test.mjs`
- **保留规则**：在 Ticket 03 清退旧 DOM 模态抽屉渲染代码时，**必须保留** `extension/ui/ops-drawer.mjs` 对上述纯逻辑的导出（或将其纯函数抽离至独立纯逻辑模块并由 `extension/ui/ops-drawer.mjs` 透传 re-export），确保该 3 套核心单测全程 0 改动常绿。

### 1.3 冻结核心零改动自检命令（每票收尾必跑）

```powershell
git diff --stat -- `
  extension/transports `
  extension/session.mjs `
  extension/batch-queue.mjs `
  extension/contract-adapter.mjs `
  extension/features/bm-workbench.mjs `
  extension/features/page-workbench.mjs `
  extension/features/pixel-workbench.mjs `
  extension/features/accept-workbench.mjs `
  extension/features/assign-workbench.mjs `
  extension/features/share-workbench.mjs `
  extension/features/bm-add-ad-account.mjs `
  extension/features/page-admin-removal.mjs `
  extension/features/role-hierarchy.mjs
```

要求输出为空（`0 files changed`）。

---

## 2. `ui-src/` 技术栈、官方组件映射与离线编译配置

### 2.1 技术栈与官方 `shadcn/ui` Zinc Dark 组件映射

前端视图工程独立置于仓库根目录 `ui-src/`，采用 `Vite + React + TypeScript + Tailwind CSS`，100% 调用公开成熟开源组件（严禁原地手搓基础组件与自定义样式壳层）：

| 业务界面元素 | 选用开源组件 / 原语 | 主题与交互约束 |
| --- | --- | --- |
| 左侧导航壳层与底部固定槽位 | `shadcn/ui` 官方 **`Sidebar`** 成套壳层组件（`SidebarProvider` / `SidebarHeader` / `SidebarContent` / `SidebarFooter` / `SidebarInset`） | `npx shadcn@latest add sidebar` 直接拉取现成成品，内置 `Zinc` Dark 预设变量，0 手搓 CSS 壳层 |
| 三栏主从布局与右侧拖拽分栏 | `shadcn/ui` `Resizable`（`react-resizable-panels`：`PanelGroup` / `Panel` / `PanelResizeHandle`） | 默认约 `62% : 38%`，1pt 细分割线，配置最小/最大宽度防止塌陷 |
| 按钮 / 组合更新按钮 | `shadcn/ui` `Button` | Zinc Dark 阶梯，加载态内置 `lucide-react` `Loader2` 旋转，禁额外横幅 |
| 更新范围气泡 | `shadcn/ui` `Popover`（`@radix-ui/react-popover`） | 单实例紧贴锚点，点击外部或 `Esc` 收起 |
| 高密度资产表与选择态 | `@tanstack/react-table` + `shadcn/ui` `Table` / `Checkbox` | 锁死首列宽度、`tabular-nums` 等宽双行、前端 `20 / 30 / 50`（默认 `20`） |
| 表单输入 / 文本域 / 下拉 / 单选 / 开关 | `shadcn/ui` `Input` / `Textarea` / `Select` / `RadioGroup` / `Switch` / `Label` | 数量或格式约束仅作 Label 短后缀（如 `（≤ 100）`）或 `placeholder` |
| 模块页签（任务队列三模块等） | `shadcn/ui` `Tabs`（`@radix-ui/react-tabs`） | `BM 管理 / 主页管理 / 像素管理` 三模块切割 |
| 24 小时归档折叠区 | `shadcn/ui` `Collapsible`（`@radix-ui/react-collapsible`） | 默认折叠，支持一键清空（触发破坏性确认） |
| 人工 6–8 位安全验证码弹窗 | `shadcn/ui` `Dialog`（`@radix-ui/react-dialog`） | 居中紧凑模态；提交前清空输入，严守纯内存 Vault 边界 |
| 破坏性移除 / 放弃 / 清空确认弹窗 | `shadcn/ui` `AlertDialog`（`@radix-ui/react-alert-dialog`） | 左「取消」、右 1–2 字具体动词破坏按钮，防回车误触，正文仅列目标名/ID |
| 真实报错 / 限流 / 安全熔断提示 | `shadcn/ui` `Alert` | 仅异常或阻塞态渲染，正常态严禁渲染 |
| 复制反馈与轻提示 | `sonner`（`Toaster` + `toast`） | 极简暗黑样式，无外网依赖；或行内短暂图标切换 |
| 图标体系 | `lucide-react` | 本地打包内联 SVG，零远程字体/图标请求 |

### 2.2 离线编译产物与 MV3 CSP / 0 外网请求红线

- **确定性无 hash 产物**：
  - `extension/ui-dist/workbench.js`（**严禁使用 `.mjs` 扩展名**，配置 Vite `rollupOptions.output` 固定单入口或确定性静态文件名，且关闭随机 hash）
  - `extension/ui-dist/workbench.css`
  - 上述产物离线编译后纳入 Git 跟踪，确保 `extension/` 可直接作为 Chrome 已解压扩展零依赖加载。
- **Manifest V3 CSP 硬红线**：
  - `extension/workbench.html` 仅通过 `<link rel="stylesheet" href="ui-dist/workbench.css">` 与 `<script type="module" src="ui-dist/workbench.js"></script>` 加载本地静态资源；
  - 严禁任何内联 `<script>`、内联事件处理器、`eval` / `new Function`；
  - 严禁任何外部 CDN、Google Fonts、在线图标或第三方遥测，确保隔离 Chrome QA 满足 `HTTP(S) 请求 0，脚本错误 0`。
- **Ticket 04 待清退旧文件清单**：
  - `extension/shell.css`
  - `extension/ui/flows.css`
  - `extension/ui/controls.js`
  - 旧原生 DOM 壳层与视图拼接逻辑（`extension/v2-shell.mjs`、`extension/features/bm-management.mjs`、`extension/features/page-management.mjs`、`extension/features/pixel-management.mjs` 及 `extension/ui/` 中不再被冻结核心/纯逻辑依赖的旧 DOM 渲染器，保留 `createOpsQueueAggregator` / `OPS_MODULES` / `resolveModuleForKind` 导出）。

### 2.3 插件与工具链边界（放弃 Mobbin · 仅用 Google 官方插件）

- **正式放弃使用 Mobbin**：后续全流程**严禁调用 Mobbin 或任何除 Google 官方以外的第三方插件 / 商业 MCP**。
- **唯一核准工具链闭环**：
  1. **Google 官方插件**：仅使用 `modern-web-guidance`、`chrome-devtools`、`gemini-api`；
  2. **项目内纯开源现成组件（0 手搓零件）**：通过本机 Node/npm 直接运行 `npx shadcn@latest init`（`Zinc` Dark）与 `npx shadcn@latest add` 拉取官方现成组件成品组装；
  3. **项目本地静态规范**：布局与交互逻辑以本项目 `.agents/skills/apple-design/`（Apple HIG 桌面端 123 篇离线文档）为裁决标准。

---

## 3. Apple HIG Desktop (`macOS`) 布局与交互逐项验收标尺

> **工具链与参考基准（已同步支线决议）**：已正式放弃使用 Mobbin，且全流程停用一切非 Google 官方第三方插件。所有组件 100% 通过 `npx shadcn@latest add` 直接拉取官方现成开源成品（含成套 `Sidebar`、`Resizable`、`Table`、`Popover`、`Dialog`、`AlertDialog`、`Tabs`、`Sonner` 及内置 `Zinc` Dark 主题，零手搓零件），空间排版与交互逻辑严格对齐本项目 `.agents/skills/apple-design/` 桌面规范，真机视觉与无障碍验收统一通过 Google 官方 `chrome-devtools` 与 `modern-web-guidance` 执行。

| HIG 规范维度 | 依据文档 | 本项目落地与逐项验收标准 |
| --- | --- | --- |
| 三栏主从 Split View | `split-views.md` | 左固定窄导航 + 中主表 + 右无遮罩并排 Inspector 分栏；1pt 细分割线；默认 `62% : 38%`；设置合理 `minSize` / `maxSize` 防分割线消失；右上角 `×` 与 `Esc` 可收起 |
| 左侧窄导航栏 | `sidebars.md` | 层级 ≤ 2 级；主 `<nav>` 严格 4 入口（仪表盘 / BM 管理 / 主页管理 / 像素管理）持久高亮当前项；底部固定区由上至下：固定「任务队列」槽位（活跃/暂停时 6px 琥珀微圆点 + 等宽数字）→ 账号身份卡 → 复制排障日志 |
| 单行顶栏与零位移工具栏 | `toolbars.md` | 顶栏单行（左主标题、右「更新」Split Button）；工具栏单行定高零位移（左恒定宽度「已选 N」胶囊含原地清空图标 + 中部全部动作按钮原位平铺按 `0 选 / ≥1 选 / 单选 1 项` 原地切换 `disabled` + 右侧搜索框） |
| 轻量范围 Popover | `popovers.md` | 更新范围选择器紧贴锚点弹出，单实例互斥，点击外部或按 `Esc` 收起，不锁死背景操作 |
| 高密度数据表 | `lists-and-tables.md` | 短无标点列头；锁死首列复选框列宽；`tabular-nums` 等宽双行「名称 + 悬浮复制编号」；按 `role-hierarchy.mjs` 输出纯中文单一最高**账户权限**；6px 语义微状态灯（绿/琥珀/红）；固定底部分页栏（`20 / 30 / 50`，默认 `20`） |
| 极度克制模态 | `modality.md` | 所有常规多步业务流（含 **BM 归属认领**）全部在右侧并排分栏完成，零遮罩；全站仅保留人工验证码 `Dialog` 与破坏性操作 `AlertDialog` 两类居中弹窗 |
| 破坏性二次确认弹窗 | `alerts.md` | 涵盖移除 BM 成员/撤销邀请、移除**共享广告账户**、移除**公共主页**个人管理员/**合作 BM**/撤销待处理授权、**放弃未执行项**、清空 24h 归档；左「取消」、右 1–2 字具体动词破坏按钮；默认不以回车触发破坏；支持 `Esc`；正文仅列目标名称/ID，零说教 |
| 暗黑两级表面与无障碍 | `dark-mode.md` + `SKILL.md` | 98% 纯黑白灰 + Apple Dark Mode `base` / `elevated` 两级表面层级；正文与次要文本对比度 `≥ 4.5:1`；完整纯键盘导航与清晰 `focus-visible` 环；尊重 `prefers-reduced-motion` |

### 右侧单槽位并排分栏并发勾选状态机

1. **单槽位互斥**：业务操作面板与全局「任务队列」共享唯一右侧分栏槽位。
2. **输入态实时同步**：第 1 步输入态实时同步左表勾选，不满足动作门槛时原地禁用提交按钮。
3. **核对态与执行态快照锁定**：进入第 2 步核对态与第 3 步就地执行态后立即锁定 `plan` / `batchId` 快照，左表后续任何勾选变更绝不篡改已核对或执行中的批次。
4. **核对态勾选变更轻提示**：核对态下若左表勾选与快照不一致，仅在分栏顶栏浮现轻量「按新勾选重新核对」按钮，由操作员主动点击重算。
5. **切主导航行为**：切换左侧主导航自动收起原页面业务输入/核对面板；若当前右分栏为全局「任务队列」，切页保持展开并自动对齐目标模块页签。

---

## 4. 全站「零解释性注释小字」逐模块清退对照表

| 所在区域 | 旧版冗余/说教文案（必须清零） | 新版唯一允许呈现 |
| --- | --- | --- |
| 仪表盘顶栏 | 副标题“核验当前登录 FB 账号与关联 BM 上下文…” | 仅 `h1` 标题「仪表盘」 |
| 仪表盘身份状态栏 | 正常态 `#verification-message`“已核实当前操作身份…”常驻绿/灰提示条 | 正常态隐藏；仅真实报错、限流冷却或**账号级安全熔断**（含 `2136001`）时渲染 `Alert` |
| 仪表盘 3 张资产直达卡 | 卡片下方功能解释小字（“查看关联 BM…”等） | 仅「模块名 + 等宽数字」：`BM 管理` 核验后显示名下 **BM** 数，`主页管理` / `像素管理` 未按需拉取时显示 `—`，拉取后显示精确数字 |
| 仪表盘活跃任务区 | 引导废话“打开右侧「操作记录」可查看…”与无任务占位横幅 | 有活跃/暂停任务时仅渲染单行纯数据条（`活跃任务 X · 已暂停 Y` + `查看队列`）；无活跃任务完全隐藏 |
| 三张资产工作区顶栏与留白态 | 页面副标题、长段默认留白引导句、顶部“完整分页”常驻条 | 顶栏仅主标题 + 右侧「更新」组合按钮；留白态仅 `未加载数据` + `更新` 按钮 |
| BM 接入 / BM 纳入主页 / 像素分享等操作面板 | 全部 `<details>` 折叠说明框（`#bm-connect-notice` / `#bm-add-page-risk-notice` / `#pixel-share-notice`）、单选项下方解释小字 | 彻底删除；数量/格式约束仅作 Label 短后缀（如 `（≤ 100）`）或 `placeholder` |
| 破坏性确认弹窗 | 大段后果解释与安全提醒长文 | 仅标题 + 目标名称/ID 列表 + 左「取消」/ 右 1–2 字动词破坏按钮 |
| 加载态与复制反馈 | 页面级加载中横幅、长段复制成功提示文案 | 加载态收入按钮内 Spinner（保留 `aria-busy`）；复制反馈走轻量 `Sonner` Toast 或行内短暂图标反馈 |

---

## 5. 自动化接缝、QA 保留矩阵与 64 套单测盘点

### 5.1 必须原样保留的自动化接缝与 `#id` 矩阵

1. **全局编程接缝**：`globalThis.__WB_QA__` 必须完整暴露 `getState`、`setEnvironment`、`verify`、`navigate`。
2. **壳层与导航**：`#workbench-shell`、`#dashboard`、`#feature-root`、`.wb-nav`、`#asset-nav`、`#nav-dashboard`、`#nav-bm`、`#nav-page`、`#nav-pixel`、`#sidebar-identity-card`、`#sidebar-account-name`、`#sidebar-mode-label`、`#copy-diagnostics`、`#copy-diagnostics-status`。
3. **仪表盘**：`#verification-status`、`#verification-message`（异常/阻塞态渲染）、`#verify`、`#account-id`、`#bm-count`、`#bm-summary`、`#asset-entry-cards`、`#pending-batches-banner`（有活跃/暂停任务时渲染）。
4. **三张资产工作区（`bm` / `page` / `pixel`）**：
   - `#*-workspace-panel`、`#*-blank-state`
   - `#*-update-trigger`（保留 `data-updated-seq`、`aria-busy`）、`#*-update-scope-trigger`、`#*-update-popover`
   - `#*-table-search`、`#*-selected-count`、`input[data-bm-id]` / `input[data-page-id]` / `input[data-pixel-id]`
   - `#*-pagination-total`、`.wb-pagination-size`
   - 全部既有动作按钮与右侧面板表单控件 `#id`
5. **人工安全验证弹窗**：`#two-step-verification-dialog` 及全部内部控件 `#id`。
6. **严禁回流的废弃 ID 黑名单**：`#mode-fixture`、`#mode-live`、`#identity`、`#scenario`、`#sidebar-mode-dot`、`#diagnostics-preview`、`#bm-add-page-permissions`、`#page-action-audit`、`#page-auth-tab-audit`。

### 5.2 Ticket 03 同步迁移的 9 组 Chrome QA 旧断言清单

| 影响范围 | 具体 QA 文件与位置 | 旧断言内容 | 迁移目标 |
| --- | --- | --- | --- |
| 留白态文案 | `qa/chrome-smoke.mjs`（L129, L136）、`qa/chrome-bm.mjs`（L22）、`qa/chrome-page.mjs`（L24） | 校验旧长段留白说教文案 | 改为断言 `未加载数据` 与可见的 `更新` 按钮，且无长段副标题/说明 |
| 已删除的折叠风险框 | `qa/workbench-actions.mjs`（L179–194）、`qa/chrome-bm-add-page.mjs`（L54, L62–63, L72–82） | 校验 `#bm-add-page-risk-notice` 折叠框展开与文案 | 移除对 `#bm-add-page-risk-notice` 的依赖，直接断言表单提交、核对与结果 |
| 右悬浮耳标迁移 | `qa/chrome-queue.mjs`、`qa/workbench-actions.mjs` 等 | 依赖 `#ops-ear-tab` / `#ops-ear-count` | 迁移至左栏底部固定任务队列槽位 `#nav-task-queue` 及其微圆点计数 |
| 旧模态抽屉选择器 | `qa/workbench-actions.mjs` 及相关 `qa/chrome-*.mjs` | 依赖 `#ops-drawer[open]`、`dialog[open]:not(#ops-drawer)` 及旧内部类名 | 抽象为右侧并排分栏统一语义选择器（如 `[data-slot="inspector-pane"]` / `[data-inspector-mode="queue|action"]`）与受控模态选择器 |

### 5.3 64 套单测精确分类（39 常绿 + 25 升级）

1. **39 套冻结核心 / 静态门禁单测（全程 0 改动常绿）**：
   - 36 套纯底层核心、传输、协议、队列、状态机与门禁单测；
   - 3 套导入 `createOpsQueueAggregator` 纯逻辑的核心单测：`tests/bm-live-unlock-contracts.test.mjs`、`tests/wave6-code-review-fixes.test.mjs`、`tests/wave7-p1-performance.test.mjs`。
2. **25 套 DOM / `MockElement` 视图单测（Ticket 03 升级为 `happy-dom` 真实组件行为测试）**：
   - V1/V2 视图与壳层行为单测：`accept-view.test.mjs`、`asset-lookup-view.test.mjs`、`assign-view.test.mjs`、`share-view.test.mjs`、`drawer.test.mjs`、`v2-shell-dashboard.test.mjs`、`v21-monochrome-shell-pagination-and-roles.test.mjs`、`v21-scoped-ops-and-item-refresh.test.mjs`、`v21-seamless-2fa-and-permissions.test.mjs`；
   - 工作台挂载与 UI 集成单测：`bm-add-page-workbench.test.mjs`、`bm-remove-auth.test.mjs`、`bm-transport-and-queue.test.mjs`、`bm-workbench.test.mjs`、`page-roster-and-audit.test.mjs`、`page-workbench.test.mjs`、`pixel-v2-workbench.test.mjs`、`v2-code-review-fixes.test.mjs`、`wave7-p0-live-fixes.test.mjs`、`wave8-ui-fixes.test.mjs`、`wave85-live-fixes.test.mjs`、`wave86-self-business-user.test.mjs`、`wave9a-review-and-profile-ux.test.mjs`、`wave9b-two-step-ui-and-resume.test.mjs`、`wave9d-review-hardening-and-roster-ux.test.mjs`、`workbench.test.mjs`。
   - 注：升级时保留全部原有业务行为断言，仅将 `MockElement` 驱动替换为 `happy-dom` + 真实 React 组件挂载，并同步零解释性注释小字与右分栏并发勾选状态机的新行为断言。

---

## 6. Expand–Contract 四票拆解与派发执行简报

### Ticket 01：第 1 步（Expand）`ui-src/` 离线编译基座 + 左侧 `Sidebar` 壳层 + 仪表盘 + BM 管理主表样板页

- **Title**：初始化 `ui-src/` + 官方 `shadcn/ui` Zinc Dark 离线编译链，并交付「左侧 `Sidebar` 壳层 + 仪表盘 + BM 管理主表」真实样板页
- **Blocked by**：无
- **端到端交付物**：
  1. 初始化 `ui-src/`（`Vite + React + TS + Tailwind CSS`），通过 `npx shadcn@latest init`（`Zinc` Dark）与 `npx shadcn@latest add` 直接拉取现成开源成品（`sidebar`、`button`、`table`、`checkbox`、`select`、`popover`、`radio-group`、`input`、`alert`、`tooltip`、`sonner`、`separator`、`scroll-area` 等，**0 手搓零件**），根 `package.json` 增加 `build:ui` 脚本；
  2. 配置 Vite 无 hash 确定性离线输出至 `extension/ui-dist/workbench.js`（非 `.mjs`）与 `extension/ui-dist/workbench.css`，验证零外网引用、零内联脚本、零 `eval`；
  3. 建立 `ui-src/` 对 11 个冻结核心模块的只读适配层及 `globalThis.__WB_QA__` 完整接缝；
  4. 率先落地「左侧 `Sidebar` 4 入口壳层（含底部 `#nav-task-queue` 槽位 + 身份卡 + 复制排障日志）+ 去废话仪表盘（未拉取显示 `—`）+ BM 管理主表（顶栏更新 Split Button/Popover、恒宽零位移工具栏、高密度 `@tanstack/react-table` 与底部 `20/30/50` 分页）」，并通过过渡桥接层保证未迁移的主页管理、像素管理与旧操作面板在样板阶段仍可正常挂载不崩。
- **验收门禁**：
  - `npm run build:ui` 成功生成确定性 `extension/ui-dist/workbench.js` 与 `workbench.css`（0 外网请求、符合 MV3 CSP）；
  - 冻结核心 `git diff` 为 `0`；
  - 本机 `dsh --profile headless` 三轴初审通过 + Google 官方 `chrome-devtools` / Chrome 真机截图与本地预览获用户肉眼验收。
- **推荐执行载体**：本统筹会话派发专职子 Agent（或新开独立对话）。

### Ticket 02：第 2A 步 · 右侧 `Resizable` 单槽位并排分栏 + BM 四大面板 + 三模块任务队列 + 2FA/高危弹窗

- **Title**：落地 `shadcn/ui` `Resizable` 右侧无黑幕单槽位分栏、BM 四大业务面板、三模块任务队列与双受控居中模态
- **Blocked by**：Ticket 01
- **端到端交付物**：
  1. **右侧单槽位并排分栏与并发勾选状态机**：接入 `shadcn/ui` `Resizable`（`62% : 38%`、1pt 细分割线、最小/最大宽度限制、`×` / `Esc` 收起），实现输入态实时同步左表勾选、核对态/执行态锁定 `plan`/`batchId` 快照与「按新勾选重新核对」轻按钮；
  2. **BM 四大操作面板与就地执行明细**：完成 **BM 接入**、成员「增加授权」、增加资产（公共主页 + 广告账户，含**归属认领**与**访问权限申请**）与「删除授权」，全量清退 `<details>` 折叠说明框；
  3. **全局三模块「任务队列」分栏**：按 `BM 管理 / 主页管理 / 像素管理` 三页签切割，支持单条 `↻ 刷新` / 重试、暂停与**恢复批次**、以及基于 `Collapsible` 的默认折叠 24h 归档；
  4. **两类受控居中弹窗**：`#two-step-verification-dialog` 6–8 位人工安全验证码 `Dialog`（纯内存 Vault 闭环）与全部破坏性移除/撤销/放弃/清空归档的紧凑 `AlertDialog`（左「取消」右 1–2 字具体动词、防回车误触、零说教）。
- **验收门禁**：
  - `npm run build:ui` 通过且 0 外网请求；
  - 冻结核心 `git diff` 为 `0`；
  - 本机 `dsh --profile headless` 审查 + Google 官方 `chrome-devtools` 核验分栏并发勾选与双模态焦点安全。
- **推荐执行载体**：派发新子 Agent 或新开独立对话。

### Ticket 03：第 2B 步 · 主页管理与像素管理全量视图及右侧并排分栏迁移

- **Title**：按同一现成组件栈与 Apple HIG 规范完成主页管理与像素管理主表及全部右侧并排分栏迁移
- **Blocked by**：Ticket 01, Ticket 02
- **端到端交付物**：
  1. **主页管理工作区**：单行顶栏 + `Popover` 范围更新 + 留白态（`未加载数据` + `更新`）+ 零位移工具栏 + 高密度 `@tanstack/react-table` + 右侧并排「主页授权」分栏（批量授权与四段管理员名册双页签，配合 `#PWD_BROWSER:5` 密码重验与破坏性移除 `AlertDialog`）；
  2. **像素管理工作区**：单行顶栏 + `Popover` 范围更新 + 留白态 + 零位移工具栏 + 高密度表格 + 右侧并排分栏（跨 **BM** 像素分享、待接受核验一键接收、**广告账户分配**与分享查询）；
  3. 全站达成 100% `shadcn/ui` 现成组件化与零解释性注释小字，完整保留第 5.1 节全部 QA `#id` 与 `globalThis.__WB_QA__`，彻底消除黑名单废弃 ID。
- **验收门禁**：
  - `npm run build:ui` 通过且 0 外网请求；
  - 冻结核心 `git diff` 为 `0`；
  - 本机 `dsh --profile headless` 审查 + 全页暗黑视觉与无障碍核验。
- **推荐执行载体**：派发新子 Agent 或新开独立对话。

### Ticket 04：第 3 步（Contract）清退旧手搓样式、`happy-dom` 测试升级与全量门禁收口

- **Title**：清退旧手搓 DOM/CSS、升级 25 套视图单测至 `happy-dom`、同步 9 组 Chrome QA 旧断言并全绿封版
- **Blocked by**：Ticket 02, Ticket 03
- **端到端交付物**：
  1. 清退 `extension/shell.css`、`extension/ui/flows.css`、`extension/ui/controls.js` 及不再使用的旧原生 DOM 视图拼装文件，严格保留 `extension/ui/ops-drawer.mjs` 中 `createOpsQueueAggregator` / `OPS_MODULES` / `resolveModuleForKind` 纯逻辑导出；
  2. 将第 5.3 节列出的 25 套 DOM/`MockElement` 视图单测升级为 `happy-dom` 真实 React 组件行为测试；
  3. 按第 5.2 节迁移表同步 9 组离线 Chrome QA 中的旧断言（留白文案、已删 `#bm-add-page-risk-notice`、`#nav-task-queue` 槽位与右分栏统一选择器）；
  4. 核验 `extension/ui-dist/` 与 `ui-src/` 同步无漂移，采集核心界面暗黑真机截图复核并移交板块三 DeepSeek 终审。
- **验收门禁**：
  - 冻结核心 `git diff` 为 `0`；
  - 39 套冻结核心单测 0 改动全绿 + 25 套升级视图单测全绿；
  - `node scripts/check.mjs` 全量门禁退出 `0`（5 项静态门禁 `findings: 0`、64 套单测全绿、9 组隔离 Chrome QA 全绿且 `HTTP(S) 请求 0，脚本错误 0`）。
- **推荐执行载体**：派发新子 Agent 或新开独立对话。
