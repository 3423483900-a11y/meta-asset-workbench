Status: done
Blocked by: None

# 01: 初始化 ui-src 离线编译基座与左侧 Sidebar 壳层、仪表盘、BM 管理主表样板页

**What to build:** 建立独立于冻结核心的 `ui-src/`（`Vite + React + TypeScript + Tailwind CSS`）前端工程与 `shadcn/ui`（Zinc Dark 预设）离线确定性编译链，输出 `extension/ui-dist/workbench.js` 与 `extension/ui-dist/workbench.css`，并交付真实可交互样板页：官方 `Sidebar` 左侧 4 入口壳层（底部含固定「任务队列」槽位、账号身份卡与「复制排障日志」）、去废话仪表盘（未按需拉取显示 `—`，无正常态提示框）以及 BM 管理高密度主表（单行顶栏 + `Popover` 范围更新 + 恒宽零位移工具栏 + `@tanstack/react-table` + `20/30/50` 分页）；同时通过过渡桥接确保主页管理、像素管理与既有操作面板在样板阶段仍可正常挂载。

**Blocked by:** None (can start immediately)

- [x] 根目录新增 `package.json`（含 `build:ui`）并在 `ui-src/` 通过官方 `npx shadcn@latest init`（Zinc Dark）与 `npx shadcn@latest add` 拉取现成成品组件（0 手搓基础零件）
- [x] `npm run build:ui` 生成无 hash 确定性产物 `extension/ui-dist/workbench.js`（非 `.mjs`）与 `extension/ui-dist/workbench.css`，外部化全部 `../extension/**` 模块，零外网 `http(s)://` 请求，严守 MV3 CSP
- [x] 左侧官方 `Sidebar` 壳层严格保持 4 个主导航按钮（仪表盘 / BM 管理 / 主页管理 / 像素管理），底部固定「任务队列」槽位（`#nav-task-queue`）取代旧右悬浮耳标，后接身份卡与复制排障日志
- [x] 仪表盘与 BM 管理主表严格达成全站零副标题、零解释性注释小字，保留完整 `globalThis.__WB_QA__` 接缝与必选语义 `#id`，不回流废弃黑名单 ID
- [x] 11 个冻结核心模块与过渡期既有扩展模块 `git diff` 为空，且 `node scripts/check.mjs --unit-only` 全部通过（5 项静态门禁 `findings: 0` + 64 套单测全绿）

## Comments

- **2026-12-10 验收签收**：
  - 构建验证：`npm run build:ui` 退出码 `0`（产出 `extension/ui-dist/workbench.js` 与 `workbench.css`，零随机 hash，零 `../workbench.mjs` 导入，零外网字体/请求）。
  - 对比度验证：`node .agents/skills/apple-design/scripts/contrast.mjs` 全项 `≥ 5.94:1`（主文本 `16.90:1`，次要文本 `7.27:1`–`7.63:1`）。
  - 静态门禁与单测：`node scripts/check.mjs --unit-only` 全部通过（5 项静态门禁 `findings: 0`，64 套单测 `527/527 PASS`），21 个冻结核心文件 SHA256 与基线 100% 一致。
  - `dsh --profile headless` 独立冷审 #1 复审结论：`VERDICT: PASS`（首轮 7 项阻断/高危项已全部整改闭环；3 条非阻断观察记入 Ticket 04 收口清理）。
