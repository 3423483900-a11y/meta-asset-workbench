# 视图层 shadcn/ui 离线编译架构、底层核心零触碰与零解释性注释文案铁律

状态：accepted（演进 [ADR-0006](0006-v2-shell-and-multi-scope-serial-queue.md) 与 [ADR-0010](0010-monochrome-product-shell-and-scoped-ops-records.md) 的视图层实现形态；将原“全仓零构建”收紧为“底层协议与队列核心零构建、仅视图层离线编译”）。

## 背景与既有决策冲突点

[ADR-0006](0006-v2-shell-and-multi-scope-serial-queue.md) 与 [ADR-0010](0010-monochrome-product-shell-and-scoped-ops-records.md) 确立了四入口默认留白壳层、纯黑白灰去工程化视觉与模块切割记录，但当时沿用了手写原生 DOM 构造器（`extension/ui/controls.js`）、手搓样式表（`extension/shell.css`、`extension/ui/flows.css`）及原生模态 `<dialog>` 抽屉。在真实业务高频操作中暴露出三项结构性问题：

1. **手搓组件粗糙与模态遮挡**：手写样式与交互原语缺乏成熟商业后台的密度、焦点管理与并排分栏能力，模态抽屉遮黑并锁死底层资产表，阻断操作员边核对边勾选或复制编号；
2. **教学式解释小字泛滥**：页面副标题、正常态身份确认横幅、卡片与单选项下的功能解释、折叠安全说教与默认留白说教挤占有效业务视口；
3. **底层核心防回归要求极高**：传输层、双通道契约适配、多作用域分级串行队列、双轨编号五项互证、纯本地密码信封与 `doc_id` 动态自愈已通过现网与全量离线门禁验证，视图换代绝不能触碰底层任何一行协议或队列逻辑。

## 决策内容

1. **视图层引入 Vite + `shadcn/ui` 公开开源组件库并离线编译至 `extension/ui-dist/`**：
   - 新建独立前端视图工程目录 `ui-src/`（`Vite + React + TypeScript + Tailwind CSS`），100% 调用官方 `shadcn/ui`（`Zinc / Neutral` 纯正黑白灰暗黑主题）、`@radix-ui/react-*`、`@tanstack/react-table`、`lucide-react`、`react-resizable-panels` 与 `sonner` 等公开成熟开源组件，严禁原地徒手搓基础组件与布局样式；逐步淘汰 `extension/shell.css`、`extension/ui/flows.css` 与 `extension/ui/controls.js`。
   - 构建产物以确定性本地静态资源离线编译至 `extension/ui-dist/`，由 `extension/workbench.html` 直接加载；严格遵守 Chrome Manifest V3 CSP（`script-src 'self'`、零内联脚本、零 `eval`）与零外网 CDN / 字体 / 图标 / 遥测请求，保持隔离验收 `HTTP(S) 请求 0，脚本错误 0`。
2. **底层业务与协议核心 100% 冻结零改动**：
   - 冻结核心清单：`extension/transports/*`、`extension/session.mjs`、`extension/batch-queue.mjs`、`extension/contract-adapter.mjs`、`extension/features/*-workbench.mjs`、`extension/features/bm-add-ad-account.mjs`、`extension/features/page-admin-removal.mjs`、`extension/features/role-hierarchy.mjs`。
   - 视图层重构全周期内，上述模块严禁修改任何一行代码（`git diff` 必须为 `0`）；`ui-src/` 仅以只读 `import` 方式调用冻结核心导出的状态机、控制器与 `ContractTransportAdapter` 接口，严禁在视图层复制或篡改分页判据、五项互证、持久化键与分级串行节流规则。
3. **全站「零解释性注释小字」铁律**：
   - 全站可见文本严格限定为两类：**真实业务数据**（**FB 账号**名称、UID、**BM** / **公共主页** / **像素** / **广告账户**名称与编号、统计数字、单一最高中文**账户权限**、**核验状态**、时间戳）与**控件自身标签**（导航项、按钮文案、表头、表单字段名、必要输入占位符，以及真实报错或限流/**账号级安全熔断**阻塞反馈）。
   - 彻底清零且严禁换壳重现：页面标题下方的副标题、正常态下的“已核实当前操作身份…”空话提示框（提示条仅在实际报错、限流或 `2136001` 安全验证阻塞时渲染）、入口卡片与单选项下方的功能解释小字、活跃任务横幅引导废话、操作面板内的安全说明框以及默认留白页的教学说教文案。

## 权衡与不可逆原因

- **以单向离线视图编译换取工业级组件确定性**：放弃视图层手写原生 DOM 的“免编译”，引入 `ui-src/ → extension/ui-dist/` 本地构建步骤，但通过本地静态产物保留 `extension/` 作为标准已解压 MV3 扩展离线直装与零外网依赖特性。
- **视图层单向适配底层冻结契约**：底层核心 `0` 行改动意味着一切视图交互升级（如并排分栏、高密度表格与就地进度展示）均须由前端视图层适配既有 `*-workbench.mjs` 状态机与 `globalThis.__WB_QA__` 自动化测试接缝，彻底隔离协议与风控回归风险。
