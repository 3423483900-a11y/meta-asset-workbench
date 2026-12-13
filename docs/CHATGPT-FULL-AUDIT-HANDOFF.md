# Meta 资产工作台（V2.2）全量代码检索与优化审计交接文档（致 ChatGPT）

> **文档用途**：本交接文档用于引导 **ChatGPT** 对本仓库（`Meta 资产工作台`，Chrome Manifest V3 扩展 + `ui-src/` React/shadcn 离线视图层）执行一次**自顶向下、全仓覆盖的深度优化审计**，系统性输出架构重构、协议加固、性能与包体优化、安全卫生、前端体验、测试门禁与文档治理的完整优化清单与落地路线图。
>
> **基线快照日期**：2026-12-13 · **审计分支**：`audit/v22-snapshot`（从 `integration/pixel-v1` 切出并打包提交 V2 / V2.1 / Track2 UI / V2.2 当前完整快照） · **脱敏级别**：100% 脱敏（严禁在任何产出中引入真实账号 ID、BM ID、邮箱、Cookie、Token 或原始 HAR 内容）。

---

## 0. 给 ChatGPT 的直接任务指令（Audit Prompt）

请你以 **Principal Staff Architect + Chrome MV3 / Meta 协议安全审计专家 + React/TypeScript 前端性能专家** 的视角，结合本文档提供的项目地图、架构红线与实测线索，**全量检索本仓库源码、配置、构建链路、测试与文档**，回答以下核心问题：

1. **当前项目在哪些地方存在真实、可量化的优化空间？**（覆盖架构解耦、巨型文件拆分、协议与防风控健壮性、安全与脱敏卫生、前端打包与渲染性能、状态机与并发容错、UI/UX 与可访问性、测试与静态门禁、文档与仓库治理八大维度。）
2. **每一项优化的证据位置、根因、收益与风险是什么？**（必须给出精确的 `文件路径:行号` 或符号名证据，严禁泛泛而谈或凭空臆测。）
3. **哪些“看似常规的优化”会直接违反本项目 ADR 铁律而绝对不能做？**（每条提案必须显式核对是否与 `ADR-0001`–`ADR-0011`、`GLOSSARY.md`、`CODING_STANDARDS.md` 冲突；若确需修订某条 ADR，必须单独标注冲突点与修订理由。）
4. **如何按投入产出比（ROI）与风险分级排期落地？**（输出 P0 立即止血 / P1 高 ROI 架构与工程提效 / P2 深度重构与性能打磨 / P3 长期治理的分波次路线图。）

---

## 1. 项目业务定位与当前演进阶段

### 1.1 核心业务域（以当前登录的 FB 账号为中心）

本项目是一个**100% 纯本地运行、零远端后端、零外网遥测**的 Chrome Manifest V3 扩展工作台，面向 Meta 广告投放与资产运维团队，统一管理三大核心业务域：

1. **BM 管理（Business Manager）**：BM 列表与最高**账户权限**识别、**BM 接入**（邀请链接读取与接受）、成员授权邀请（`基本权限` / `完全访问权限`）与撤销/移除（含双人审批流与自身账号防误删）、BM 增加/移除**共享广告账户**（保护**自有广告账户**）、BM 增加**公共主页**（**归属认领** / **访问权限申请**，含 3 跳解析与双轨 ID 互证）。
2. **公共主页管理（Page / ProfilePlus）**：个人**公共主页**全量分页（**主页公开编号** / **主页内部编号**双列展示）与投放资格核验、个人「批量授权」（本地 WebCrypto `#PWD_BROWSER:5` 密码信封重验）、四段「管理员列表」与撤销待处理授权、移除个人管理员与**合作 BM**（保护**归属 BM**）、**本地脱敏变更流水**。
3. **像素管理（Pixel / Dataset）**：跨来源 BM 的**像素分享**（自动按来源 BM 拆批 + 4 态写前防重预检）、**共享协议**待接受核验与插件内「一键接收」+ 逐像素权限回查、**广告账户分配**与回查、分享关系查询。

### 1.2 演进历程与现状快照

| 阶段 | 核心交付 | 当前状态 |
| --- | --- | --- |
| **V1** | 像素分享 / 协议接受 / 广告账户分配、双通道隔离、`meta-session-transport.mjs` | 已冻结（`meta-session-transport.mjs` 禁止新增 V2 业务） |
| **V2（Wave 1–9D）** | 四入口默认留白壳层、多作用域分级串行队列、BM 管理、主页管理、纯本地 `#PWD_BROWSER:5` 加密、受控插件内 6–8 位 2FA 闭环 | 已完成并收口 |
| **V2.1** | 三层抗 `doc_id` 腐烂自愈、纯黑白灰去工程化壳层、三模块切割操作记录、BM 增加广告账户、主页移除管理员/合作 BM、像素直接接收 | 已完成并收口 |
| **Track2 UI（ADR-0011）** | 清退旧手写 DOM/CSS，新建 `ui-src/`（Vite + React 19 + TypeScript + Tailwind v4 + `shadcn/ui`），离线编译至 `extension/ui-dist/`，并排可拖拽右侧检视栏，全站零解释性注释小字 | 已完成并收口 |
| **V2.2（Phase A–C）** | 补齐 6 处插件内 2FA 闭环 + 挑战过期重触发、`parseJsonBody` 末片 `is_final` 合并、`/latest/settings/` 直切、`graph.facebook.com` DNR 规则、已验活 Tier 1 Graph 迁移（`inviteBmMember` `EMPLOYEE` 与 `cancelBmInvite` 经独立深模块 `bm-graph-member-transport.mjs` 落地） | 已完成并收口 |

> **关键现状提醒**：截至 2026-12-13，`node scripts/check.mjs --static-only` 5 项静态扫描全部 `PASS (findings: 0)`；V2.2 收官时全量门禁达到 524+ 单测全绿 + 9 组 Chrome 隔离 QA 全绿（`HTTP(S) 请求 0，脚本错误 0`）。当前已为本次全仓审计从 `integration/pixel-v1` 切出 `audit/v22-snapshot` 快照分支并清理了原根目录未脱敏 HAR 残余，仓库仍存在明显的代码体积、工具链门禁、打包配置与文档同步优化空间。

---

## 2. 仓库定量规模与架构总览

### 2.1 代码库定量盘点（2026-12-13 实测）

| 模块目录 | 文件数 | 总行数 | 说明 |
| --- | --- | --- | --- |
| `extension/**/*.mjs` | 55 | 26,823 | 无头核心运行时、双通道适配器、传输层、加密/2FA、队列、业务状态机与脱敏夹具 |
| `ui-src/src/**/*.{ts,tsx,css}` | 48（TS/TSX）+ 2（CSS） | 15,839 | React 19 + TypeScript + `shadcn/ui` + Tailwind v4 视图层源码 |
| `extension/ui-dist/` | 2 | — | 离线编译产物：`workbench.js`（**1,617.6 KB**，未压缩）+ `workbench.css`（**127.0 KB**） |
| `tests/**/*.mjs` | 67（含 helpers） | 31,211 | `node:test` 单元测试 + `happy-dom` React 组件行为测试 |
| `qa/*.mjs` | 11（9 组 QA + 2 驱动） | ~2,150 | 离线隔离桌面 Chrome MV3 端到端 QA |
| `scripts/check.mjs` | 1 | 695 | 统一门禁（5 项静态扫描 + 单元测试 + 9 组 Chrome QA） |
| `docs/` + 根目录规范 | 26+ | — | `GLOSSARY.md`、`CODING_STANDARDS.md`、`ADR-0001`–`0011`、架构/协议文档 |
| `.scratch/` | 9 个子项目目录 | — | 各阶段规格、任务票与现网诊断记录（非运行时代码，但含历史待办与已签收证据） |

### 2.2 系统分层架构图

```mermaid
flowchart TB
    subgraph ViewLayer["视图层：ui-src/ -> 离线编译 extension/ui-dist/"]
        HTML["extension/workbench.html"] --> Bundle["workbench.js + workbench.css"]
        Bundle --> App["App.tsx + useWorkbenchRuntime.ts"]
        App --> Views["Dashboard / BM / Page / Pixel Views"]
        App --> Inspector["RightInspectorPane + *InspectorFlows + TaskQueuePanel"]
        App --> Modals["TwoStepVerificationDialog + DestructiveConfirmDialog"]
        Views & Inspector & App --> Bridge["src/lib/ext-bridge.ts (@ext/* external ESM)"]
    end

    subgraph CoreLayer["无头核心层：extension/ (原生 ESM，零构建)"]
        Bridge --> Features["features/*-workbench.mjs + controllers (bm/page/pixel)"]
        Bridge --> Ops["ui/ops-drawer.mjs (纯非 DOM 队列聚合器)"]
        Features --> Session["session.mjs (动态上下文 + 两级熔断)"]
        Features --> Queue["batch-queue.mjs + batch-persistence.mjs (Web Locks + 分级串行节流)"]
        Features --> Adapter["contract-adapter.mjs (统一操作名 + 契约校验 + RETIRED_DOC_IDS)"]
        Adapter --> Env["environment.mjs (双通道硬隔离 + CONFIG_UNAVAILABLE fail-closed)"]
    end

    subgraph TransportLayer["传输与协议层：extension/transports/ & 顶层传输"]
        Env -->|Browser Session| Base["transports/session-base.mjs + session-provider.mjs + net-rules.mjs"]
        Base --> T_BM["bm-session-transport.mjs + bm-graph-member-transport.mjs + bm-ad-account-write-transport.mjs"]
        Base --> T_Page["page-session-transport.mjs + page-admin-removal-transport.mjs + password-envelope.mjs"]
        Base --> T_Pixel["meta-session-transport.mjs (V1 冻结) + pixel-accept-transport.mjs"]
        Base --> T_2FA["two-step-verification.mjs (纯内存 Vault) + docid-self-heal.mjs"]
        Env -->|Official Graph v24.0| T_Graph["graph-transport.mjs + public-graph.mjs (严格隔离)"]
        Env -->|Fixture| Fixtures["features/*-fixtures.mjs (离线脱敏夹具)"]
    end
```

---

## 3. 不可逾越的架构与业务红线（ChatGPT 审计前必读）

任何优化建议**必须**尊重以下已确立的架构决策与工程铁律。如某项优化需要调整既有 ADR，必须在报告中单列「ADR 冲突与修订提案」说明原因与权衡。

### 3.1 十一项架构决策（ADR-0001 – ADR-0011）速查

| ADR | 核心铁律（审计时严禁违背） |
| --- | --- |
| **ADR-0001** | 脱敏样本离线复放与独立验收边界；严禁把真实业务数据或凭证混入测试夹具。 |
| **ADR-0002** | 所有网页 GraphQL `doc_id` / `friendlyName` / 固定参数必须外置到 `extension/config/session-contracts.json`；`extension/**/*.mjs` **零硬编码 `doc_id`**（`RETIRED_DOC_IDS` 除外）。 |
| **ADR-0003** | **严禁并发批写！** 单批次同一时刻仅提交 1 项，相邻提交必须保持随机节流间隔（防 Meta 风控）。 |
| **ADR-0004** | **双通道硬隔离**：`browser-session` 与 Official Graph `v24.0`（`graph-transport.mjs`）严禁混用凭证或静默降级；浏览器会话凭证（`c_user`/`xs`/`EAAB`/`EAAI`/`fb_dtsg`/`lsd`）**纯内存隔离，零落盘**；存储读取异常必须 fail-closed 返回 `CONFIG_UNAVAILABLE`。 |
| **ADR-0005** | Browser Session BizKit 数据集语义与严格只读口径：字段缺失、关系缺省或仅能看见资产时一律 fail-closed 保留未知态，严禁推定“无权限/未关联”而重复写入。 |
| **ADR-0006** | 四入口默认留白壳层（初进不自动拉取资产）、多作用域（`mode + accountId + scopeId`，支持 `bmId`/`ACCOUNT`/`PERSONAL`）分级串行队列（高敏写操作 5–12s、单批 ≤ 15 项）与两级故障停发（限流局部停发、`2136001`/登录失效触发**账号级安全熔断**）。 |
| **ADR-0007** | **双轨编号五项互证**（FB 账号 + 所属范围 + 资产类型 + 业务/公开编号 + 内部对象编号），严禁回退或混用外部 Profile ID 与内部 Page ID；`2136001` 仅对受控 6–8 位人工验证码走纯内存 Vault（TTL 5 分钟、错 3 次硬熔断），`PASSKEY`/CAPTCHA/Checkpoint 一律 fail-closed 降级 Meta 原生页。 |
| **ADR-0008** | 纯本地 WebCrypto `#PWD_BROWSER:5` 密码信封（拉公钥 `credentials: 'omit'`、用后清零内存缓冲）；「记住密码」为唯一显式受控例外（仅用户主动勾选写入 `page.auth.remembered-password.v1.<accountId>`，支持一键清除，严禁流入日志/流水/诊断）。 |
| **ADR-0009** | **纯本地零服务端三层抗 `doc_id` 腐烂**：① Browser Session 内等价可替代项优先走版本化 Graph REST（仍归属 `browser-session` 通道，严禁复用到 `graph-transport.mjs`）；② GraphQL 失效时无凭证 bundle 嗅探自愈；③ 热覆盖存储（拦截 `RETIRED_DOC_IDS`）。 |
| **ADR-0010** | 去工程化纯黑白灰产品壳层（正式运行锁定 `live`、移除模式切换等研发控件，仅留非 UI 接缝 `globalThis.__WB_QA__`）、三模块切割操作记录、资产表统一分页（`20/30/50`）、单一最高中文**账户权限**映射。 |
| **ADR-0011** | `ui-src/` 100% 采用成熟开源组件（`shadcn/ui` 等）离线编译至 `extension/ui-dist/`，严守 **MV3 CSP** 与 **0 外网请求**（无 CDN、无远程字体/图标/遥测）；**全站零解释性注释小字**（仅展示真实业务数据 + 控件自身标签 + 真实阻塞/错误反馈）。 |

> **关于 ADR-0011「底层核心零改动」的审计口径说明**：ADR-0011 冻结核心模块是为了防止 **Track2 视图层重写期间**意外破坏协议与状态机。在本次全仓优化审计中，请将建议明确区分为两类：
> - **A 类（不触碰冻结核心）**：视图层 `ui-src/`、构建配置、门禁脚本 `scripts/check.mjs`、仓库卫生、文档同步、测试结构；
> - **B 类（需显式解冻并走全量门禁的核心重构）**：`extension/transports/`、`extension/features/*-workbench.mjs`、`batch-queue.mjs`、`session.mjs`、`contract-adapter.mjs` 等底层深模块拆分与协议加固（并对照 `CODING_STANDARDS.md §1.3` 已规划的 `/improve-codebase-architecture` 拆分目标）。

### 3.2 通用工程红线（摘要，详见 `CODING_STANDARDS.md`）

1. **禁止传输 handler 裸 `throw`**：必须归一化为标准 `Failure` 并写入白名单脱敏诊断（`session-diagnostics.mjs`，严禁自由文本/邮箱/长数字业务 ID/凭证）。
2. **禁止伪造肯定回执与宽松回查**：严禁仅凭 HTTP 200 或 `acknowledged && status === undefined` 放行。
3. **严格分页判据**：唯一合法续页为 `page_info.has_next_page === true` 且游标非空未重复；缺标志/循环/失败必须保留已读行并标「完整性未知」或 `READ_FAILED`。
4. **异步返回后身份二次复核**：每次 `await`/`fetch` 返回后须复核 `signal?.aborted`、`accountId`、`revision` 与 `beforeSend`。
5. **协议八条硬规则（R1–R8）**：占位符解析失败阻断、`jazoest` 现算、`X-FB-LSD === lsd`、`__crn` 按需、校验 `extensions.is_final !== false`、区分 Graph 与 BizKit HTTP 200 语义、BM 请求必填 `__bid`、读侧兼容 Relay `@defer` 多段合并（详见 `docs/META-PROTOCOL-REFERENCE.md §3`）。

---

## 4. 全仓核心文件地图与超标热点清单

### 4.1 体积超标文件 Top 榜（重点审计目标）

`CODING_STANDARDS.md §1.3` 明确划定 `extension/**/*.mjs` 单文件预警线为 **1,500 行或 50 KB**；同时 `ui-src/src/` 已出现同等量级的巨型 TSX 文件：

| 层次 | 文件路径 | 行数 | 大小 | 初步观察 |
| --- | --- | ---: | ---: | --- |
| 核心状态机 | `extension/features/bm-workbench.mjs` | **3,283** | 128.4 KB | 远超预警线（2.2x）：混合 BM 列表、接入、成员邀请、移除授权、增加主页、回查与队列编排 |
| 传输层 | `extension/transports/bm-session-transport.mjs` | **3,147** | 115.4 KB | 远超预警线（2.1x）：虽已拆出 `bm-graph-member-transport.mjs` 与 `bm-ad-account-write-transport.mjs`，主体仍过胖 |
| V1 冻结传输 | `extension/meta-session-transport.mjs` | **2,604** | 98.6 KB | V1 冻结（像素 + 身份核验主传输），仍残留旧 `EAAG` 兜底等历史包袱 |
| 核心状态机 | `extension/features/page-workbench.mjs` | **2,484** | 95.0 KB | 远超预警线（1.7x）：混合主页列表、投放资格、批量授权、密码存储、管理员名册与本地审计流水 |
| 传输层 | `extension/transports/page-session-transport.mjs` | **1,958** | 74.7 KB | 远超预警线（1.3x）：混合主页分页、投放资格、身份切换、密码重验、邀请/撤销与 SSR 预加载解析 |
| 视图层检视器 | `ui-src/src/components/inspector/BmInspectorFlows.tsx` | **1,814** | 73.1 KB | 6 个 BM 写操作流全部堆叠在单文件 |
| 视图层检视器 | `ui-src/src/components/inspector/PixelInspectorFlows.tsx` | **1,792** | 75.4 KB | 分享预检/目标修正/协议接收/广告账户分配/分享查询堆叠在单文件 |
| 核心状态机 | `extension/features/pixel-workbench.mjs` | **1,339** | 49.1 KB | 紧贴 1,500 行 / 50 KB 预警线 |
| 传输层 2FA | `extension/transports/two-step-verification.mjs` | **1,325** | 45.9 KB | 紧贴预警线，承载 Vault、GraphQL 调用、多方式读取、发码/验码与 Fixture Store |
| 视图层检视器 | `ui-src/src/components/inspector/PageInspectorFlows.tsx` | **1,258** | 52.1 KB | 批量授权、管理员名册与移除、变更记录堆叠在单文件 |
| 视图层类型 | `ui-src/src/types/extension.d.ts` | **1,140** | 34.8 KB | 手工维护的 `@ext/*` 环境类型声明，存在与 `.mjs` 运行时漂移风险 |
| 视图层主表 | `ui-src/src/components/PixelManagementView.tsx` | **930** | 37.5 KB | 与下两文件存在大量重复的表格/分页/勾选/复制/更新浮层样板 |
| 视图层主表 | `ui-src/src/components/BmManagementView.tsx` | **912** | 36.8 KB | 同上 |
| 视图层主表 | `ui-src/src/components/PageManagementView.tsx` | **876** | 35.4 KB | 同上 |
| 视图层队列 | `ui-src/src/components/inspector/TaskQueuePanel.tsx` | **849** | 34.6 KB | 跨模块任务队列、恢复、2FA 重触发与归档面板 |
| 核心队列 | `extension/batch-queue.mjs` | **814** | 35.7 KB | 多作用域队列、Web Locks、持久化与限流/熔断协调 |
| 视图层弹窗 | `ui-src/src/components/modals/TwoStepVerificationDialog.tsx` | **707** | 27.4 KB | 6–8 位人工验证码多渠道弹窗 |
| 视图层运行时 | `ui-src/src/runtime/useWorkbenchRuntime.ts` | **579** | 21.6 KB | 全局运行态 Hook + `__WB_QA__` 桥接 + 存储监听 |

### 4.2 其余关键基础文件索引

- **运行时与适配底座**：`extension/manifest.json`、`extension/background.mjs`、`extension/open-workbench.mjs`、`extension/environment.mjs`、`extension/session.mjs`（534L）、`extension/session-provider.mjs`（566L）、`extension/contract-adapter.mjs`（569L）、`extension/session-diagnostics.mjs`（207L）、`extension/net-rules.mjs`（63L）、`extension/runtime-config.mjs`（114L）、`extension/task-scheduler.mjs`（40L）、`extension/graph-transport.mjs`（87L）、`extension/public-graph.mjs`（80L）。
- **已拆分深模块（可作架构拆分样板）**：
  - `extension/transports/session-base.mjs`（616L）
  - `extension/transports/password-envelope.mjs`（653L）
  - `extension/transports/docid-self-heal.mjs`（423L）
  - `extension/transports/bm-graph-member-transport.mjs`（351L）
  - `extension/transports/bm-ad-account-write-transport.mjs`（219L）
  - `extension/transports/page-admin-removal-transport.mjs`（165L）
  - `extension/transports/pixel-accept-transport.mjs`（144L）
  - `extension/features/bm-add-ad-account.mjs`（420L）、`extension/features/page-admin-removal.mjs`（273L）、`extension/features/two-step-queue-helper.mjs`（260L）、`extension/features/role-hierarchy.mjs`（118L）、`extension/features/id-list.mjs`（34L）。
- **契约配置**：`extension/config/session-contracts.json`（714L，24 读 + 20 写）、`extension/config/live-reads.json`、`extension/config/live-writes.json`、`extension/config/authorization.json`、`extension/config/fixture.json`、`extension/features/registry.json`。
- **视图层桥接与构建**：`ui-src/package.json`、`ui-src/vite.config.ts`、`ui-src/tsconfig*.json`、`ui-src/src/App.tsx`（348L）、`ui-src/src/lib/ext-bridge.ts`（332L）、`ui-src/src/lib/safe-meta-url.ts`（74L）、`ui-src/src/lib/two-step-retrigger.ts`（70L）。
- **门禁与测试**：`scripts/check.mjs`（695L）、`tests/helpers/happy-dom-workbench.mjs`（435L）、`qa/chrome-driver.mjs`（169L）、`qa/workbench-actions.mjs`（347L）及 9 组 `qa/chrome-*.mjs`。

---

## 5. 八大必检优化维度与已核实线索清单

> 下述线索均经 2026-12-13 实仓核验，请 ChatGPT **逐项深挖验证，并主动发掘未列出的隐藏问题**。

### 维度一：安全、凭证隔离与仓库卫生（优先检查 P0）

1. **【已发现 P0 门禁漏洞】脱敏扫描覆盖面不足（曾漏检根目录 2.4 MB 未脱敏原始 HAR）**：
   - 背景：打包推送前已在本地删除根目录误生成的未脱敏原始 HAR 文件 `System.Collections.Specialized.OrderedDictionary` 并补充了 `.gitignore`（`*.har`、`System.Collections.*`、`.env*`）。
   - **仍存在的门禁漏洞**：`scripts/check.mjs` 中 `SECRET_SCAN_ROOTS = ['extension', 'docs', 'scripts', '.scratch']` **未覆盖仓库根目录、`ui-src/`、`tests/`、`qa/`**，导致静态脱敏扫描当时报 0 findings 而漏检该高危文件。
   - 请审计：`SECRET_SCAN_ROOTS` 应如何升级为全仓白名单排除（仅排除 `node_modules/`、`.git/`、`ui-dist/`、二进制文件及受控脱敏自测夹具）？
2. **敏感内存与存储生命周期深审**：
   - 核查 `extension/transports/password-envelope.mjs` 的 Curve25519/AES-256-GCM 实现、`finally` 清零、以及 `remembered-password` 存储键的 `TRUSTED_CONTEXTS` 边界；
   - 核查 `extension/transports/two-step-verification.mjs` 纯内存 Vault 在跨账号切换、会话 `AbortSignal` 触发、TTL 超时、3 次错码锁死时的清理是否无遗漏；
   - 核查 `extension/transports/bm-session-transport.mjs` 中 `bm.connect.session-tokens.v1.<accountId>` 在所有失败/取消/放弃/重开分支下是否均立即清零且绝不渗入 `plan.rows`；
   - 核查 `ui-src/src/lib/safe-meta-url.ts` 与所有 `window.open` / `<a href>` 渲染路径，确认无开放重定向或 XSS 风险；
   - 核查 `extension/manifest.json` 权限最小化与 CSP 声明（`host_permissions`、`permissions`、`incognito: "split"`）。
3. **Git 分支与历史整理**：
   - 本次审计分支 `audit/v22-snapshot` 为一次性整合 V2–V2.2 + Track2 变更的快照提交（基线父提交仍为 V1 Stage 3 `36ce557`），请评估后续合并回主线前的分支治理与提交拆分策略。

### 维度二：代码结构、模块化与巨型文件拆分

1. **核心层 5+2 个巨型 `.mjs` 拆分设计**（对接 `CODING_STANDARDS.md §1.3` 深模块原则）：
   - `extension/features/bm-workbench.mjs`（3,283L）与 `extension/transports/bm-session-transport.mjs`（3,147L）：按业务子域（BM 列表/接入、成员邀请与名册、成员与广告账户移除、BM 增加主页 3 跳解析与写入）设计清晰深模块边界；
   - `extension/features/page-workbench.mjs`（2,484L）与 `extension/transports/page-session-transport.mjs`（1,958L）：拆分主页列表+投放资格、批量授权+重验流程、管理员名册+本地审计流水；
   - `extension/features/pixel-workbench.mjs`（1,339L）与 `extension/transports/two-step-verification.mjs`（1,325L）：评估职责边界与拆解必要性；
   - `extension/meta-session-transport.mjs`（2,604L）：虽然 V1 冻结，但仍承担像素与身份核验主传输，请评估是继续冻结并在外围演进，还是拆出像素读/写独立深模块后退役。
2. **视图层巨型 TSX 与跨页面重复代码**：
   - `BmInspectorFlows.tsx`（1,814L）、`PixelInspectorFlows.tsx`（1,792L）、`PageInspectorFlows.tsx`（1,258L）：每个文件内含 3–6 个独立子流程，请按子流程拆分为独立组件文件并抽取共享表单/预览/确认原语；
   - `BmManagementView.tsx`（912L）、`PageManagementView.tsx`（876L）、`PixelManagementView.tsx`（930L）：检查是否存在重复的资产表头工具栏、更新范围浮层、双行可复制「名称 / ID」单元格、底部分页栏、勾选状态同步逻辑，评估抽取统一 `<AssetDataTable>` / `<RefreshScopePopover>` / `<CopyableIdentityCell>` 复用组件的 ROI。
3. **手工类型声明漂移与 V1 遗留壳层**：
   - `ui-src/src/types/extension.d.ts`（1,140L）完全手工维护且无与 `extension/**/*.mjs` 的一致性校验（如 JSDoc `@ts-check` 或契约测试），请检查是否存在类型签名与真实导出不一致的隐患；
   - 核查 `extension/features/registry.json` 中 4 个 V1 条目（`asset-lookup.mjs`、`share.mjs`、`accept.mjs`、`assign.mjs`）以及 `extension/labs/queue.html` / `queue.mjs` 是否仍被业务或测试依赖，识别可清理死代码。

### 维度三：Meta 协议健壮性、抗腐烂与 Graph 迁移

1. **R1–R8 协议硬规则全传输层一致性审计**：
   - 逐一检查 `meta-session-transport.mjs`、`bm-session-transport.mjs`、`bm-graph-member-transport.mjs`、`bm-ad-account-write-transport.mjs`、`page-session-transport.mjs`、`page-admin-removal-transport.mjs`、`pixel-accept-transport.mjs`、`two-step-verification.mjs`：
     - 是否所有 handler 都捕获异常、零裸 `throw`、统一写白名单诊断？
     - 是否所有 BizKit 写回执都校验 `extensions.is_final !== false` 且绝不以 `acknowledged && status === undefined` 放行？
     - 是否所有读侧 GraphQL 都正确处理 Relay `@defer` 多段分片合并？
     - 是否存在 `await` 后漏做 `signal?.aborted` / `accountId` / `revision` / `beforeSend` 二次复核的竞态点？
     - 是否还存在 `EAAG` 无效回退残留（如 V2.2 票 05 复审留下的 `meta-session-transport.mjs:536-545` `verifyIdentity` EAAG 兜底）？
2. **三层抗 `doc_id` 腐烂（`docid-self-heal.mjs`）审计**：
   - 审计动态 bundle 嗅探匹配精度、缓存过期与清理策略、热覆盖冲突处理、并发触发自愈时的去重（single-flight），以及对 `RETIRED_DOC_IDS` 的拦截完整性。
3. **剩余协议演进路径评审**：
   - 对照 `docs/META-PROTOCOL-REFERENCE.md §5`，评估 `inviteBmMember(ADMIN)` 补测、Tier 1 暂缓项（`removeBmAdAccount` M1、`removeBmMember` M4）与 Tier 2 候选（`/{pixelId}/shared_agencies` 快速辅助读、`/{pageId}/assigned_users`）的前置条件与接口预留是否合理。

### 维度四：前端打包体积、依赖卫生与运行时性能

1. **【已发现高 ROI】打包配置与产物体积优化**：
   - `ui-src/vite.config.ts` 当前显式设置了 **`minify: false`**，导致 `extension/ui-dist/workbench.js` 高达 **1.62 MB**！请核查为何禁用 minify（是否仅因调试或 `happy-dom` 测试？启用 esbuild/oxc minify + 保留 sourcemap 策略或生产构建是否影响 MV3 CSP 与 QA？预计可压缩 60%+）。
   - 检查 `extension/ui-dist/workbench.css`（127 KB）是否存在未清理的样式冗余。
   - 检查 `ui-src/package.json` 依赖卫生：
     - `shadcn`（CLI 工具）被装在 `dependencies` 而非 `devDependencies`；
     - `next-themes`（通常用于 Next.js）、`cn`、`tw-animate-css` 是否实际被源码使用？
     - `ui-src/src/assets/` 中的 Vite 模板残留文件（`hero.png`、`react.svg`、`vite.svg`）及 `ui-src/public/`（`favicon.svg`、`icons.svg`）是否为死文件？
     - `ui-src/src/components/ui/` 中是否有未被引用的 shadcn 原语文件？
2. **React 渲染性能与状态管理粒度**：
   - 审查 `ui-src/src/runtime/useWorkbenchRuntime.ts`（579L）与 `ui-src/src/App.tsx`（348L）：大颗粒 Context/Props 透传、高频 `opsCounts` / 进度订阅更新是否引起无关资产大表整棵子树重渲染？
   - 审查三张资产表在大数据量（如 500+ BM / 1,000+ 主页 / 2,000+ 像素）下的计算开销：搜索筛选、`@tanstack/react-table` 列定义与行数据是否稳定 memoized、全量分页拉取时 `task-scheduler.mjs` 预算让出是否生效、勾选状态用数组 `selectedBms/Pages/Pixels` 遍历查找是否存在 $O(N^2)$ 热点。
3. **扩展启动与静态资源加载**：
   - 审查 `loadWorkbenchFeatures()` 在启动时动态 `import` 7 个 `features/*.mjs` 及多次 `fetch` JSON 的瀑布流开销与内存驻留（尤其是把巨大的 `*-fixtures.mjs` 也在 `live` 模式下默认加载进内存！）。

### 维度五：状态机、并发队列与 2FA 闭环容错

1. **多作用域队列与锁机制（`batch-queue.mjs` + `batch-persistence.mjs` + `session.mjs`）**：
   - 审查 Web Locks API 持锁、跨标签页 `localStorage` 同步、`chrome.storage.local` 与 `localStorage` 双写一致性（尤其是存储配额溢出 `QuotaExceededError` 或单边写入失败时的降级与数据一致性）；
   - 审查多作用域停止位合并顺序（`CODING_STANDARDS.md §6.2`）与所有 8+ 种队列 `kind` 的限流/熔断恢复行为；
   - 审查批次 `unknown`（「结果待核验」）项在长期无法回查确认时是否有优雅的排查/放弃闭环，避免队列死锁。
2. **2FA 闭环与生命周期边界**：
   - 审查 `two-step-queue-helper.mjs`、`ui-src/src/lib/two-step-retrigger.ts`、`TaskQueuePanel.tsx` 与 `TwoStepVerificationDialog.tsx` 之间的状态交接，检查连续触发、切号、切 Tab、重开工作台、TTL 过期重触发等极端时序是否存在竞态或监听器泄漏（验证 `WeakSet` 订阅去重与 `AbortSignal` 清理）。

### 维度六：UI/UX 一致性、可访问性与 ADR-0011 合规性

1. **全站「零解释性注释小字」扫描**：
   - 全量检索 `ui-src/src/**/*.tsx` 中的中文可见文案，排查是否残留副标题、正常态提示条、选项解释小字、说教型空态或内部错误码裸露。
2. **元数据与交互细节打磨**：
   - **【已发现】`extension/manifest.json` 仍停留在 V1 文案**：`name: "像素资产工作台"`、`default_title: "打开像素资产工作台"`、`description: "在当前 Chrome 环境管理 BM 间的像素分享、共享协议和广告账户分配。"`，而 `workbench.html` 标题已是「Meta 资产工作台」且覆盖 BM/主页/像素三域；
   - 审查键盘可达性、焦点回退（`App.tsx` `handleCloseInspector`）、模态框与右侧检视栏 ESC 关闭冲突、窄屏下 `ResizablePanelGroup` 最小宽度与布局溢出。

### 维度七：自动化门禁、测试金字塔与开发体验（DX）

1. **【已发现】`scripts/check.mjs` 存在 5 项明显门禁盲区**：
   - **未执行 `ui-src` 类型检查与 Lint**：`ui-src/package.json` 已配 `tsc -b` 与 `oxlint`，但 `scripts/check.mjs` 完全没有调用它们；
   - **未校验 `ui-src/` ↔ `extension/ui-dist/` 产物同步**：改了 `ui-src/` 忘记 `npm run build:ui` 时门禁无法发现源码与构建产物漂移；
   - **脱敏扫描覆盖不全**：`SECRET_SCAN_ROOTS` 漏扫仓库根目录、`ui-src/`、`tests/`、`qa/`；
   - **任务票扫描覆盖不全**：`scanIssueCommentsIntegrity` 硬编码只扫 `.scratch/v2-workbench/issues`，漏扫 `.scratch/v2-1-closure/issues`、`.scratch/track2-ui-shadcn/issues`、`.scratch/v22-protocol-2fa-graph/issues`；
   - **缺少文件体积预算与零注释/外网请求静态守护**：`CODING_STANDARDS.md §1.3` 定义了 1,500 行 / 50 KB 红线但无自动化报警；`ui-src` 缺少禁止外部 URL / 远程字体的静态检查。
2. **测试套件维护性与速度优化**：
   - 当前 `tests/` 有 67 个文件、31,211 行，大量文件按历史波次命名（`wave6-*`、`wave7-*`、`wave8-*`、`wave85-*`、`wave86-*`、`wave9a-*`、`wave9b-*`、`wave9d-*`、`v21-*`、`v22-*`），同一模块的断言分散在 5–8 个文件中；
   - 评估：测试去重/按领域重组可行性、单测/Chrome QA 并行提速空间（当前全量门禁约 100–120 秒）、以及 `ui-src` 组件级边界测试（如 `TwoStepVerificationDialog`、`TaskQueuePanel`、错误边界 `ErrorBoundary`）的覆盖缺口。

### 维度八：文档漂移与历史资产治理

1. **【已发现】核心架构文档与实际文件漂移**：
   - `docs/HANDOFF-V2-ARCHITECTURE.md` 第 3 行仍称本项目为「零构建的 Chrome Manifest V3 纯本地扩展」，且第 2 节文件索引表仍列出了 Track2 已删除的文件：`extension/shell.css`、`extension/workbench.mjs`、`extension/ui/controls.js`、`extension/ui/flows.css`、`extension/ui/inline-execution.mjs`、`extension/ui/table-pagination.mjs`、`extension/ui/verification-drawer.mjs`；同时缺少对 `ui-src/` 与 `extension/ui-dist/` 的索引说明；
   - `docs/HANDOFF-V2-ARCHITECTURE.md` 第 41 行及 `scripts/check.mjs` 的计数校验仅核对数字总数，请核查各操作清单描述是否与 `session-contracts.json` 与 `contract-adapter.mjs` 100% 一致。
2. **历史文档与 `.scratch/` 归档治理**：
   - 核查 `docs/CODEX-REVIEW-HANDOFF.md`、`docs/STAGE3-DEV-PLAN.md`、`docs/ANTIGRAVITY-V1-REVIEW.md`、`docs/FBSPIDER-REA-REPORT.md`（v1 已标过期但仍有 94 KB 留在 `docs/` 根目录）以及 `.scratch/` 下 9 个阶段目录，给出「现役权威文档 vs 历史归档目录（如 `docs/archive/`）」的清晰整理建议，降低后续 AI Agent 误读过期结论的概率。

---

## 6. 建议 ChatGPT 采用的分阶段全量检索剧本

为避免一次性读取 ~74,000 行代码导致上下文稀释，请按以下 **5 个阶段**推进全仓检索，每阶段形成中间笔记后再汇总总报告：

### Stage 1：基线规范与门禁核验（先立标尺）
- 必读：`AGENTS.md`、`GLOSSARY.md`、`CODING_STANDARDS.md`、`docs/agents/domain.md`、`docs/adr/0004`、`0006`、`0007`、`0008`、`0009`、`0010`、`0011`。
- 必查：`scripts/check.mjs`、`package.json`、`ui-src/package.json`、`ui-src/vite.config.ts`、`.gitignore`、`extension/manifest.json`。

### Stage 2：传输层、契约与安全边界深审
- 必读：`docs/META-PROTOCOL-REFERENCE.md`、`extension/config/session-contracts.json`、`extension/contract-adapter.mjs`、`extension/environment.mjs`、`extension/session-provider.mjs`、`extension/net-rules.mjs`、`extension/session-diagnostics.mjs`。
- 逐文件审阅 `extension/transports/*.mjs` 与 `extension/meta-session-transport.mjs`：
  - 全局检索 `throw `（核对是否违反零裸 `throw`）、`EAAG`（核对残留兜底）、`localStorage` / `storage.local`（核对凭证零落盘）、`is_final`（核对 R5/R8）、`assertFiveWayAssetIdentity`（核对双轨五项互证）。

### Stage 3：无头业务状态机与多作用域队列深审
- 必读：`extension/session.mjs`、`extension/batch-queue.mjs`、`extension/batch-persistence.mjs`、`extension/task-scheduler.mjs`、`extension/ui/ops-drawer.mjs`。
- 分域审阅：`extension/features/bm-workbench.mjs`、`bm-add-ad-account.mjs`、`page-workbench.mjs`、`page-admin-removal.mjs`、`pixel-workbench.mjs`、`share-workbench.mjs`、`accept-workbench.mjs`、`assign-workbench.mjs`、`two-step-queue-helper.mjs`、`asset-list.mjs`、`role-hierarchy.mjs`。
- 重点检索：重复逻辑、职责耦合、`queue.subscribe` 订阅清理、异步竞态、失败恢复与状态死锁。

### Stage 4：前端 React / shadcn/ui 视图层与桥接深审
- 必读：`ui-src/src/App.tsx`、`ui-src/src/runtime/useWorkbenchRuntime.ts`、`ui-src/src/lib/ext-bridge.ts`、`safe-meta-url.ts`、`two-step-retrigger.ts`、`ui-src/src/types/extension.d.ts`。
- 逐组件审阅：3 张主视图（`Bm/Page/PixelManagementView.tsx`）、`DashboardView.tsx`、`WorkbenchSidebar.tsx`、`RightInspectorPane.tsx`、3 个检视流巨型文件（`Bm/Page/PixelInspectorFlows.tsx`）、`TaskQueuePanel.tsx`、`InlineExecutionPanel.tsx`、`TwoStepVerificationDialog.tsx`、`DestructiveConfirmDialog.tsx`。
- 重点检查：包体与依赖、重渲染热点、ErrorBoundary 缺失、组件拆分方案、ADR-0011 零废话合规、类型漂移与 `live` 模式预加载 `*-fixtures.mjs` 的开销。

### Stage 5：测试覆盖、QA 脚本与文档一致性交叉核对
- 抽查并统计 `tests/*.test.mjs`、`tests/helpers/happy-dom-workbench.mjs` 与 `qa/chrome-*.mjs`、`qa/workbench-actions.mjs`、`qa/chrome-driver.mjs`。
- 交叉比对 `docs/HANDOFF-V2-ARCHITECTURE.md`、`README.md`、`extension/CONTRACTS.md` 与实际文件树和契约配置。

---

## 7. 本地校验命令参考（如需验证假设）

> Windows 本机环境说明详见 `docs/agents/local-env.md`。注意：若终端默认 `PATH` 无 `node`，可用本机已验证 Node 24 路径：`D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe`。

| 校验目标 | 命令 | 预期判定 |
| --- | --- | --- |
| 5 项静态门禁（极速） | `node scripts/check.mjs --static-only` | 退出码 `0`，5 项扫描 `findings: 0` |
| 静态门禁 + 全量单测 | `node scripts/check.mjs --unit-only` | 退出码 `0`，全量测试 `fail 0 / skip 0 / cancelled 0` |
| 全量门禁（含 9 组 Chrome QA） | `node scripts/check.mjs` | 退出码 `0`，9 组 Chrome QA 均输出 `HTTP(S) 请求 0，脚本错误 0` |
| 视图层 TypeScript + Vite 构建 | `npm --prefix ui-src run build` | 退出码 `0`，更新 `extension/ui-dist/workbench.{js,css}` |
| 视图层 Lint（oxlint） | `npm --prefix ui-src run lint` | 退出码 `0`，零报错 |

---

## 8. 期望 ChatGPT 输出的审计报告结构

请严格按以下结构交付你的最终审计报告，方便团队直接转成 `.scratch/` 规格与可执行任务票：

1. **执行摘要（Executive Summary）**
   - 总体健康度评分（按八大维度 1–10 分 + 一句话短评）
   - **Top 10 最高 ROI 优化项（Quick Wins & High-Impact Refactors）**
2. **全量优化问题台账（按 P0 / P1 / P2 / P3 分级）**
   - 每条记录必须包含统一字段：
     - `ID`（如 `OPT-001`）
     - `优先级`（`P0` 安全/阻断 / `P1` 高 ROI 工程与质量 / `P2` 结构重构与性能 / `P3` 长期治理）
     - `所属维度`（对应第 5 节八大维度）
     - `精确证据`（`file:line` + 关键符号/现状数据）
     - `根因与影响`（量化或场景化说明）
     - `改动分类`（`A 类：不触碰冻结核心` / `B 类：需解冻核心重构`）
     - `ADR 合规核对`（`合规` 或 `与 ADR-XXXX 冲突，建议修订理由：...`）
     - `具体落地改造方案`（可执行的模块拆分/代码级改造思路）
     - `验收标准`（具体单测/静态扫描/Chrome QA/包体或性能指标）
3. **巨型模块深拆分蓝图（Architecture Decomposition Blueprint）**
   - 针对 `bm-workbench.mjs`、`bm-session-transport.mjs`、`page-workbench.mjs`、`page-session-transport.mjs`、`*InspectorFlows.tsx` 与三张 `*ManagementView.tsx`，给出目标目录树、导出接口边界与迁移步骤（遵循深模块原则，避免碎片化薄包装）。
4. **分波次落地路线图（Wave Roadmap）**
   - 按依赖顺序拆分为 `Wave A（止血与门禁加固）` → `Wave B（包体/性能/前端收敛）` → `Wave C（核心巨型模块深拆分）` → `Wave D（协议二期与测试/文档治理）`，明确每波次的并行边界与回滚策略。
5. **已验证优秀设计与「严禁盲动」清单（Verified Strengths & Do-Not-Touch）**
   - 列出本项目中已经设计精良、不应过度重构的模块或契约边界，避免后续优化产生负收益或回归。
