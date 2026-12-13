# 30 Wave 7 P2 交互反馈、Windows 字体清晰度与深炭灰布局重构

Status: ready-for-agent
Blocked by: 29

## 背景与上游依据

- 本票解决实机反馈 ①（按钮无交互反馈/选中态丢失/按钮偏移）、②（冗余说明文字拥挤，参考图 8 折叠收纳）、③（搜索与更新重叠、按钮分裂，参考图 9 工具栏）、④（归属 BM 去掉「无归属 BM」字样）以及 Windows 字体发虚/倾斜观感。
- **已锁定的用户视觉决策**：
  1. **视觉主色风格**：保持现有**深炭灰极简黑白风**（不改为亮蓝主题），重点修复对比度、灰底层次、选中态高亮与清晰反馈；
  2. **「更新」按钮交互**：按图 9 风格重构为「上次更新时间戳 + **一键更新**主按钮（直接拉取全部）+ 独立小型**范围筛选下拉按钮**（按 ID / 按 BM 过滤）」；
  3. **主页「投放资格」列**：保留展示，不隐藏（已由 `#28` 接入真实数据源）。

---

## 实施范围（融入 Modern Web Guidance 现代原生规范）

> 若执行环境具备 `npx.cmd` 与外网，可先检索 `npx.cmd -y modern-web-guidance@latest retrieve "css,color,dark-mode,typography,precise-text-alignment,natural-interactions,viewport-aware-dropdowns,accordion,content-first-noise-reduction"`；若离线或无 `npx.cmd`，直接按下方已对齐 Chrome MV3 的原生规范落地。

### 1. CSS 级联层架构、零权重基础规则与按钮四态/等高对齐（`css` / `natural-interactions` / `spinner`）

- **声明明确 `@layer` 优先级**：在 `extension/shell.css` 与 `extension/ui/flows.css` 顶层统一声明 `@layer reset, base, components, states, overrides;`。
- **消除 ID 权重污染**：将 `extension/ui/flows.css:201-242` 中所有 `:is(#feature-root, .flow-drawer) ...` 替换为零权重 `:where(#feature-root, .flow-drawer) ...` 并放入 `@layer base`，将 `.wb-btn`、`.wb-btn-primary`、`.wb-segmented-btn[aria-pressed="true"]`、`.wb-radio-card.selected`、`.flow-primary` 与 `.danger` 放入 `@layer components` / `@layer states`，从架构上杜绝样式被覆写。
- **统一按钮几何尺寸与精确垂直对齐（`precise-text-alignment`）**：
  - 将工作台操作按钮、搜索框与已选胶囊统一为 `height: 34px; padding: 0 14px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px;`，并在支持的 Chrome 版本渐进启用 `text-box: trim-both cap alphabetic`，彻底消除按钮文字偏下与基线错位。
- **深炭灰黑白风对比度与四态反馈（`color` / `dark-mode` / `browser-ui-theming` / `motion`）**：
  - 保留 `<meta name="color-scheme" content="dark">` 与 `:root { color-scheme: dark; }`；优化深炭灰阶梯色板并确保文本对比度达 WCAG AA（`≥ 4.5:1`，如主文本 `#f3f4f6`、次要文本 `#a3aab5`、画布 `#111214`、侧栏 `#141518`、卡片 `#1a1c20`、悬浮 `#22252b`、强边框 `rgba(255,255,255,0.18)`）；
  - 使用原生 `scrollbar-color`、`scrollbar-width: thin`、`scrollbar-gutter: stable`（防滚动条出现时水平抖动）与 `accent-color` 美化浏览器原生控件；
  - 为全部按钮补齐清晰的 `:hover`、`active`（`transform: scale(0.98)`）、`:focus-visible` 高对比外框（`≥ 3:1`）、`:disabled` 明确降对比、`[aria-pressed="true"]`/`.selected` 醒目白框微亮底色与选中标记，以及纯合成层 `[data-loading="true"]` / `[aria-busy="true"]` 旋转指示器，并包入 `@media (prefers-reduced-motion: reduce)` 减动效保护。

### 2. 修复 Windows 字体发虚与数字偏斜观感（`typography` / `single-line-overflow`）

- 移除 `.wb-shell` 上的 `-webkit-font-smoothing: antialiased`（恢复 Windows Chrome ClearType 亚像素清晰渲染）；
- 将基础正文字号调优为 `13.5px/1.55`，优先现代中文无衬线栈；短标题启用 `text-wrap: balance`；
- 表格中的数字 ID（BM ID / Page ID / Profile ID / 像素 ID）改用清晰无衬线等宽数字（`font-family: var(--wb-heading-font); font-variant-numeric: tabular-nums; letter-spacing: 0.01em;`），消除 Windows `Consolas` 带斜杠 `0` 在暗底下的紧促偏斜观感；仅在诊断 JSON 代码预览 `.wb-code-preview` 中保留等宽字体；表格长名称单元格补充单行省略策略防撑破列宽。

### 3. 三页工具栏重构（图 9）+ 原生 Popover 筛选 + 折叠说明卡（图 8）+ 表格体验

- **视口自适应筛选浮层（`viewport-aware-dropdowns` / `declarative-dialog-popover-control`）**：
  - 顶栏右侧为「`上次更新 HH:mm` 状态胶囊 + **一键「更新」主按钮**（`#bm-update-trigger` / `#page-update-trigger` / `#pixel-update-trigger`，点击直接执行 `scope: 'all'`）+ 相邻小型**范围筛选下拉按钮**」；
  - 范围筛选面板优先使用原生 HTML **`popover="auto"`**（浏览器顶层渲染 + 原生外部点击与 `Escape` 自动关闭，彻底解决遮挡工具栏问题）配合 **CSS Anchor Positioning**（`anchor-name` / `position-anchor` / `position-area: block-end span-inline-start` / `position-try-fallbacks: flip-block, flip-inline`），并为测试/合成环境保留轻量化 JS `hidden`/定位兜底。
- **三页工具栏与减噪（`toolbar` / `content-first-noise-reduction` / `ime-safe-enter-submit` / `accessible-error-announcement`）**：
  - 顶栏与工具栏保持单行紧凑（合计 `< 12%` 视口高度，零 CLS）；
  - 操作工具栏（`role="toolbar"`）左侧聚拢 `[已选 N ×]` 胶囊（支持点击 `×` 一键清空勾选）+ 全部核心操作按钮；右侧放本地即时搜索框（键盘回车处理检查 `event.isComposing` 兼容中文输入法）；错误提示挂载 `role="alert"`。
- **原生折叠说明卡（`accordion` / `animate-to-intrinsic-sizes`）**：
  - 在 `extension/ui/controls.js` 新增 `buildCollapsibleNotice({ id, title, items, defaultOpen = false })`，基于原生 `<details class="wb-notice-fold">` + `<summary>`，在支持 `interpolate-size: allow-keywords` 与 `::details-content` 的 Chrome 下实现平滑开合动画；
  - 将 `page-management.mjs`、`bm-management.mjs`、`pixel-management.mjs` 抽屉中的长段风控/协议/密码规则统一折叠收纳，移除空白状态三段重复提示文案；
  - 将 `extension/features/page-management.mjs:16` 的 `formatBm` 无归属 BM 文案从 `'个人主页（无归属 BM）'` 简化为 `'个人主页'`（有归属 BM 时仍显示 `BM 名称（BM ID）`），并**保留「投放资格」列**。
- **表格粘性表头与纯 CSS 勾选高亮（`responsive-table` / `child-state-based-styling`）**：
  - 表头启用 `position: sticky; top: 0;`，并使用 `tr:has(input[type="checkbox"]:checked)` 实现零 JS 成本的整行勾选高亮。

### 4. 适配 Chrome 隔离 QA 脚本与验收

- 同步更新 `qa/workbench-actions.mjs` 及受影响的 `qa/chrome-*.mjs`（`chrome-lookup`、`chrome-share`、`chrome-accept`、`chrome-assign`、`chrome-bm`、`chrome-page`、`chrome-bm-add-page`、`chrome-smoke`）中与新「一键更新 / 范围筛选下拉 / 折叠说明 / 归属 BM 文案」相关的选择器与交互步骤，**禁止放宽任何零外网请求、零脚本错误、安全与业务断言**。

---

## 兼容性与安全红线

- 严禁修改任何传输层协议契约（`session-contracts.json`）、防风控写队列间隔或密码加密边界。
- 严禁引入外部 CDN 字体、外部 CSS 框架或构建步骤（保持 100% 纯本地零构建 MV3 扩展）。
- 保留既有核心 DOM ID（如 `#nav-*`、`#bm-table-search`、`#page-table-search`、`#pixel-table-search`、`#ops-drawer` 等），避免不必要破坏现有可访问性与测试钩子。

## 验收标准与门禁命令

- 本票涉及 `extension/` UI 与 `qa/chrome-*.mjs`，必须执行**全量门禁**（须设 `BypassSandbox: true`）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
- 退出码必须为 `0`：5 类静态门禁 `findings: 0` + 全量单元测试 `fail 0` / `skip 0` / `cancelled 0` + 全部 **9 组 Chrome 隔离 QA** 通过且每组均输出 `HTTP(S) 请求 0，脚本错误 0`。
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节（禁止重复 `## Comments` 标题），并以 **Markdown** 输出交付报告。

## Comments

### 2026-12-03 实施与验收实测摘要（#30）

- **变更文件清单**：
  - `extension/shell.css`：声明 `@layer reset, base, components, states, overrides;`，深炭灰高对比色板（WCAG AA）、移除 `-webkit-font-smoothing: antialiased` 恢复 Windows ClearType 清晰渲染、正文 `13.5px/1.55`、`text-wrap: balance`、`.mono` 表格数字改用无衬线等宽数字（仅 `.wb-code-preview` 保留等宽字体）、统一 `34px` 控件高度与 `:hover`/`:active`/`:focus-visible`/`:disabled`/`[aria-pressed="true"]`/`[aria-busy="true"]`/`[data-loading="true"]` 交互态及 `prefers-reduced-motion` 保护。
  - `extension/ui/flows.css`：声明 `@layer` 优先级，将 `:is(#feature-root, .flow-drawer)` 替换为零权重 `:where(#feature-root, .flow-drawer)` 并放入 `@layer base`；新增 `popover="auto"` 顶层范围筛选与 CSS Anchor Positioning、`buildCollapsibleNotice`（`<details class="wb-notice-fold">` + `::details-content` 平滑开合）、`[已选 N ×]` 胶囊、粘性表头与 `tr:has(input[type="checkbox"]:checked)` 纯 CSS 勾选高亮。
  - `extension/ui/controls.js`：新增 `buildCollapsibleNotice`、`wireScopePopover`、`formatClockTime`、`setAttr`，并支持 `<details open>` 与 `.drawer-close` 语义类名。
  - `extension/features/bm-management.mjs` / `extension/features/page-management.mjs` / `extension/features/pixel-management.mjs`：三页顶栏重构为「精简标题 + 上次更新时间戳 + 一键更新主按钮 + `popover="auto"` 范围筛选下拉」；工具栏左侧聚拢 `[已选 N ×]` 与核心操作按钮，右侧放本地即时搜索框（`event.isComposing` 兼容 IME）；抽屉内长段说明统一折叠收纳；`page-management.mjs` 无归属 BM 文案简化为 `个人主页` 并完整保留「投放资格」列及 `#28` 修复。
  - `qa/workbench-actions.mjs` / `qa/chrome-page.mjs`：适配一键更新、`popover="auto"` 范围筛选与折叠说明交互及 `个人主页` 文案。
  - `tests/v2-shell-dashboard.test.mjs` / `tests/bm-workbench.test.mjs` / `tests/bm-add-page-workbench.test.mjs` / `tests/bm-remove-auth.test.mjs` / `tests/page-workbench.test.mjs` / `tests/pixel-v2-workbench.test.mjs` / `tests/drawer.test.mjs`：同步覆盖 `@layer`、深炭灰令牌、零权重 `:where()`、一键更新与范围筛选、`[已选 N ×]` 清空、`个人主页` 文案与新控件单测。
- **全量门禁实测（`node scripts/check.mjs`）**：
  - 5 类静态门禁扫描：`PASS`（`findings: 0`）。
  - 9 组隔离 Chrome QA（`chrome-smoke`、`chrome-queue`、`chrome-lookup`、`chrome-share`、`chrome-accept`、`chrome-assign`、`chrome-bm`、`chrome-page`、`chrome-bm-add-page`）：**全部 9 组 PASS**，每组均输出 `HTTP(S) 请求 0，脚本错误 0`。
  - 单元测试：`456` 项中 `454` 项通过（含全部 UI 与视图单测）；另有 `2` 项既有的 `tests/wave7-p1-performance.test.mjs`（`Slice 2a` / `Slice 2b`）在未改动 `extension/transports/*` 的基线下失败，导致 `scripts/check.mjs` 总退出码为 `1`。

### 2026-12-03 微修：@layer states 基础按钮伪类权重归零（#30）

- **变更文件**：
  - `extension/ui/flows.css`：将 `@layer states` 中 3 条基础按钮伪类选择器（`:hover`、`:active`、`:disabled`）整体包入零权重 `:where(...)`，确保 `.wb-btn-primary:hover:not(:disabled)`、`button.primary:not(:disabled):hover`、`button.flow-primary:not(:disabled):hover`、`button.danger:not(:disabled):hover` 优先级严格高于基础规则。
  - `tests/v2-shell-dashboard.test.mjs`：新增静态正则断言校验 `@layer states` 基础按钮伪类外层保持 `:where(...)` 零权重。
