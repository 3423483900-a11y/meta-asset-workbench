# 编码与架构规范（V2）

本文档为 V2 工作台开发、代码审查与自动化门禁的执行基线。
领域术语与长期验收规则以 [GLOSSARY.md](GLOSSARY.md)、[领域文档与工程验收规则](docs/agents/domain.md#工程验收规则)、[V1 复盘](docs/V1-RETRO.md) 及 [ADR-0002](docs/adr/0002-operation-identifiers.md)–[ADR-0011](docs/adr/0011-shadcn-offline-view-layer-and-zero-explanatory-copy.md) 为准。

## 1. 按业务域拆分模块

1. **冻结 V1 单文件膨胀**：[meta-session-transport.mjs](extension/meta-session-transport.mjs)（V1 已近 90KB）自 V2 起冻结新增业务。严禁向其中继续堆砌 BM 管理、主页管理或新像素业务的读写与归一化代码。
2. **按业务域拆分职责**：V2 传输与业务实现必须拆分为独立模块，保持单文件职责单一：
   - **公共会话请求基座**：仅承担会话凭证提取、同源/同站请求封装、严格分页归一化与标准错误归一化。
   - **像素域**：承载像素列表、分享预检、跨 BM 分享、协议接收核验与广告账户分配。
   - **BM 域**：承载 BM 列表、邀请链接接入、成员授权邀请、主页纳入及管理员/共享广告账户移除。
   - **主页域**：承载公共主页全量分页、批量授权（含本地加密重验）、管理员列表与本地脱敏流水。
3. **单模块体积预警与深模块拆分指引**：
   - **体积预警线**：`extension/**/*.mjs` 单文件超过 **1,500 行或 50 KB** 时触发结构拆分预警（1.0 封版实测超标模块共 6 个：`extension/transports/bm-session-transport.mjs` 3,541 行 / 121.5 KB、`extension/features/bm-workbench.mjs` 3,103 行 / 111.8 KB、`extension/meta-session-transport.mjs` 2,683 行 / 98.4 KB [V1 冻结]、`extension/features/page-workbench.mjs` 2,540 行 / 88.8 KB、`extension/transports/page-session-transport.mjs` 2,081 行 / 74.2 KB、`extension/features/bm-management.mjs` 1,517 行 / 50.3 KB，已列为 1.0 封版后 `/improve-codebase-architecture` 专项拆分目标；后续新增子工作流或传输处理器前须优先拆分，禁止继续向单一巨型文件追加）。
   - **深模块原则**：拆分时应按业务子域提取**深模块**（隐藏链接/目标解析、五项互证、防重分类、写后回查等内部细节，对外仅暴露窄而稳定的职责接口），避免制造只转发参数的碎片化薄包装。
4. **统一适配器接缝**：所有读取、写前防重、写提交与写后回查必须通过 [ContractTransportAdapter](extension/contract-adapter.mjs) 的 `availability` / `execute` 调用稳定业务操作名；UI、队列与状态机严禁绕过适配器直接发请求。

## 2. 禁止 handler 裸 throw 吞诊断

1. **禁止未捕获异常**：所有 `ContractTransportAdapter` 传输 handler 内部必须捕获异常，严禁直接 `throw` 未捕获异常；否则会被适配器外层 `catch` 吞并并折算为泛化 `READ_FAILED` 或 `RESULT_UNKNOWN`，导致 HTTP 状态、阶段与平台错误码丢失。
2. **标准 `Failure` 归一化**：失败时必须返回标准 `Failure` 结构：
   - 必填字段：`ok: false`、`code`（大写下划线错误码）、`message`（面向操作员的脱敏中文说明）；
   - 可选字段：`retryAt`（平台限流或冷却返回的最早重试时间戳，供全局暂停门禁使用）。
3. **写入白名单诊断事件**：返回 `Failure` 或触发关键阶段告警前，必须向 [session-diagnostics.mjs](extension/session-diagnostics.mjs) 写入白名单事件：
   - 仅允许受控枚举（`operation`、`stage`、`channel`、`mode`、`errorCode`）、纯安全整数（`status`、`code`、`subcode`、`durationMs`、`pageCount`、`itemCount`、`retryAt`、`timestamp`）与纯布尔值（`ok`、`hasNextPage`、`identityVerified`、`throttled`）；
   - 严禁附带自由文本（如 `message`、`email`）、嵌套对象、长数字业务 ID 或任何凭证。
4. **严禁伪造肯定回执与宽松放行**：
   - 严禁仅凭外层 HTTP 200 构造成功回执；缺少针对目标资产与请求范围的明确业务确认时，写操作一律返回 `RESULT_UNKNOWN`（「结果待核验」），重试前先行回查。
   - **写后回查禁止以 `acknowledged && status === undefined` 放行**：不得因为写接口曾返回 `acknowledged: true` 且回查接口缺少明确状态字段（如 `accessStatus === undefined`）而推定成功；必须观测到针对目标资产、角色或权限关系的真实回查证据（如归属匹配、`approved`、`hasTargetBmAccess === true`、成员角色与预期一致或 `is_invite_sent === true`），否则保守记为 `unknown`（「结果待核验」）。

## 3. 双通道严格隔离与 fail-closed

1. **双通道硬隔离**：Browser Session（[session-contracts.json](extension/config/session-contracts.json)）与 Official Graph `v24.0`（[live-reads.json](extension/config/live-reads.json)、[live-writes.json](extension/config/live-writes.json)）共享统一操作名与业务返回值结构，但传输实现、契约校验与凭证来源严格隔离。
2. **禁止隐式降级与混用**：所有操作必须绑定本轮已核实的身份与通道（`mode + accountId + bmId`）；严禁跨通道隐式降级、跨通道补发或混用凭证。切换账号或 BM 后，先前的写前核对与确认状态立即失效。
3. **存储异常 fail-closed**：读取本地授权或连接配置存储（如 `chrome.storage.local`）抛错时，必须返回 `CONFIG_UNAVAILABLE` 报出配置故障并停用业务操作，严禁当作「无配置」而静默切换通道。
4. **未知态保守阻断**：字段缺失、关系数组缺省、仅能看见资产或查询范围不完整时，一律 fail-closed 保留未知态（如 `READ_FAILED` /「权限待核验」），严禁推断无权限或未关联而触发重复写入。

## 4. 契约、分页、双 ID 与熔断红线

### 4.1 `doc_id` 外置与零硬编码

- 所有网页 GraphQL `doc_id`、`friendlyName` 与固定写参数（如 `taskIDs`、`surfaceParams`）必须外置于 [session-contracts.json](extension/config/session-contracts.json)。
- `extension/**/*.mjs` 源码中严禁出现 `doc_id` / `docId` 硬编码数字常量（[contract-adapter.mjs](extension/contract-adapter.mjs) 中的退役黑名单 `RETIRED_DOC_IDS` 除外）。
- 任何新 `doc_id` 或网页端点写入配置前，必须先按 [现网抓包手册](docs/agents/live-capture-playbook.md) 完成 1 次最小 HAR 验活；已失效的 `doc_id`（如 `24040566188906095`）必须列入 `RETIRED_DOC_IDS` 并严禁复用。

### 4.2 严格分页判据

- 唯一合法续页判据为 `page_info.has_next_page === true` 且游标非空、未重复；`has_next_page === false` 即结束查询，即使 `end_cursor` 非空。
- 缺标志、异常原生续页信息、游标重复或任一页失败时，严禁折算为末页；必须保留已读行并标记「完整性未知」或返回 `READ_FAILED`。
- 仅当身份、目标与筛选范围明确且从首页完整翻至末页时，空结果才支持范围内查无；确认整份协议或拉取全部资产（如个人主页列表）严禁截断。

### 4.3 业务编号与内部对象编号五项互证

- 列表筛选、跨端比对、去重与写后回查统一使用字符串业务编号（像素 `P1`、广告账户 `C1`、主页业务 ID）；缺业务编号时严禁回退到普通数字 `id`。
- 使用内部对象编号（`OBJ1`、`C1_OBJ`、主页内部 `pageID`）读取详情或发起写入前，必须在同一身份下完成「账号 + BM + 资产类型 + 业务编号 + 内部对象编号」五项强互证（覆盖 `P1 ↔ OBJ1` 与主页 Profile ID ↔ 内部 Page ID）；出现一对多歧义或任一项不符时一律阻断。

### 4.4 串行队列与按范围熔断

- **单批串行与落盘**：同一时刻仅提交 1 项，相邻提交保持 2–5 秒随机间隔，按 `mode + accountId + bmId` 写前落盘。
- **恢复前提**：恢复批次须核对当前模式、原 FB 账号和当前 BM 均一致，且先回查所有「结果待核验」项再继续未发项。
- **按影响范围熔断**：

| 故障范围 | 处置动作 |
| --- | --- |
| 单项明确拒单 / 结果未知 | 前者记失败并继续同批其余项；后者保留「结果待核验」，重试前先行回查 |
| 目标 BM 查无 / 目标账户不可用 | 仅停发对应目标 BM 或该账户的后续项，其余目标/账户继续 |
| 来源 BM 分享受限 | 暂停该来源 BM 的分享，核实限制解除后由操作员恢复 |
| 登录失效 / 限流 / 2FA / `2136001` | 立即全局暂停同身份队列并遵守 `retryAt`，严禁自动代填或绕过验证；受控 6–8 位人工验证码仅限纯内存 Vault 闭环（见 [ADR-0007](docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) 2026-12 修订） |

## 5. 凭证、受控例外与脱敏红线

- **会话凭证纯内存隔离**：浏览器会话 Cookie（如 `c_user`、`xs`）、会话令牌（`EAAB` / `EAAG` / `EAAI`）、表单参数（`fb_dtsg`、`lsd`、`jazoest`）与原始 HTML 仅限纯内存隔离使用，严禁写入本地存储、批次进度、操作流水、日志或诊断摘要。
- **临时会话令牌走 `chrome.storage.session` 严禁落盘进批次**：需要支持同会话重开恢复的临时操作凭证（如 **BM 接入**邀请 `token`）必须仅存于浏览器会话内存存储 `chrome.storage.session`（按 `accountId` 隔离，Node 测试环境回退进程内存 `Map`），并在单项完成或批次终止/放弃后立即清除。严禁将明文 `token` 写入 `plan.rows`、`localStorage` 或 `chrome.storage.local` 批次记录（持久化记录仅保留不可逆**邀请令牌摘要**）；若会话存储中缺失 `token`，必须 fail-closed 返回 `AUTH_MISSING` / `INVALID_INPUT`。
- **「记住密码」受控例外**：仅当操作员在主页批量授权中主动勾选时，才允许将密码存于独立私有本地存储键 `page.auth.remembered-password.v1.<accountId>` 并提供一键「清除已记住密码」；读写异常返回 `CONFIG_UNAVAILABLE` 时显式报错阻断，每次提交在本地完成 `#PWD_BROWSER:5` 加密后立即清除明文与临时密钥，严禁流入批次持久化、操作流水或诊断摘要。
- **受控 6–8 位验证码纯内存 Vault 边界（[ADR-0007](docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) 2026-12 修订）**：`2136001` 触发的 `encrypted_context` 与操作员输入的 6–8 位数字验证码仅限纯内存 Vault 与提交瞬时驻留，提交前立即清空 DOM 输入，严禁写入存储、日志或诊断；Vault 记录按 `accountId` + `revision` 隔离并在切号/失效时主动清理，错满 3 次硬熔断，`PASSKEY`/CAPTCHA 一律 fail-closed 降级 Meta 原生页。
- **文档与样本 100% 脱敏**：文档、测试夹具与契约摘录中的所有账号、BM、资产 ID、邮箱与令牌，必须使用占位符（如 `{bm_id}`、`{email}`、`@token@`）或专用脱敏测试夹具，严禁残留真实凭证或真实业务数字 ID。

## 6. Wave 6–9D 防回归工程判断规范

1. **密码学与编码原语核验**：手写密码学或编码原语必须配置官方 RFC 向量与逐字节 MAC 断言，禁止仅校验外层信封结构或长度。
2. **多作用域停止位合并顺序**：多作用域停止位合并必须先按各自作用域过滤豁免（如 `TWO_STEP_SESSION_OPERATIONS`），再做 `local ?? account` 合并，防止局部停止位掩盖账号级失效。
3. **平台错误码全链穿透测试**：按平台数字错误码分支的逻辑，必须使用原始 GraphQL `errors` 响应测通解析、白名单透传与最终分支全链，严禁白名单裁剪掩盖功能性数字错误码。
4. **跨挂载工作台共享运行态边界**：跨挂载工作台共享运行态必须按 `sessionSignal` 与 `batchId` 隔离，并对 `queue.subscribe` 等事件订阅做 `WeakSet` 去重。
5. **异步返回后身份二次复核**：所有异步 `await` / `fetch` 返回后、写缓存或消耗 Vault 挑战前，必须二次复核 `signal?.aborted`、`accountId`、`revision` 与 `beforeSend`。
6. **按角色/策略分流契约强制 fail-closed**：新增按角色或子类型分流的契约白名单字段（如 `constants.graphRoles`）时，`contract-adapter.mjs` 必须拒绝缺失、空数组或未知枚举值；执行层与预检层的兜底默认值须严格收缩为已真机验活的最小集合，严禁缺省时 fail-open 放行未验活角色。

## 7. 视图层开源组件离线编译、底层核心零改动与零注释文案规范（ADR-0011）

1. **底层协议与业务状态机核心 100% 冻结零改动**：
   - `extension/transports/*`、`extension/session.mjs`、`extension/batch-queue.mjs`、`extension/contract-adapter.mjs`、`extension/features/*-workbench.mjs`、`extension/features/bm-add-ad-account.mjs`、`extension/features/page-admin-removal.mjs`、`extension/features/role-hierarchy.mjs` 在视图层重构与 UI 迭代期间严禁修改任何一行代码（`git diff` 必须为 `0`）。
   - 视图层仅允许通过只读 `import` 消费上述冻结核心模块导出的既有控制器、状态快照与适配器接口，严禁在前端组件内复制、绕过或改写分页判据、**双轨编号五项互证**、存储键名及**分级串行节流**逻辑。
2. **100% 调用公开成熟开源组件并离线编译至 `extension/ui-dist/`**：
   - 前端视图源码统一置于 `ui-src/`（`Vite + React + TypeScript + Tailwind CSS`），必须通过官方注册表与公开包原装采用 `shadcn/ui`（`Zinc / Neutral` 黑白灰暗黑主题）、`@radix-ui/react-*`、`@tanstack/react-table`、`lucide-react`、`react-resizable-panels`、`sonner` 等开源组件；严禁原地徒手搓基础交互组件与自定义样式壳层（清退 `extension/shell.css`、`extension/ui/flows.css` 与 `extension/ui/controls.js`）。
   - 编译产物必须离线打包输出至 `extension/ui-dist/` 供 `extension/workbench.html` 本地加载，严守 Chrome Manifest V3 CSP（无内联脚本、无 `eval`）与 **0 外网请求**红线（严禁引入任何外部 CDN 脚本、远程字体、在线图标或第三方遥测，确保隔离 Chrome QA 满足 `HTTP(S) 请求 0，脚本错误 0`）。
3. **全站「零解释性注释小字」硬红线**：
   - 界面文本严格仅限**真实业务数据**（账号名、UID、资产名称/编号、统计数字、按 `role-hierarchy.mjs` 映射的单一最高中文**账户权限**、**核验状态**、时间）与**控件自身标签**（导航、按钮、表头、表单字段标签、必要输入格式占位符，以及真实错误或限流/**账号级安全熔断**阻塞告警）。
   - 严禁编写或换壳保留：页面标题下方的副标题、正常态下的“已核实当前操作身份…”空话提示条（提示条仅在报错或 `2136001`/限流阻塞时才允许渲染）、入口卡片与单选项下的功能解释小字、活跃任务横幅引导废话、面板内的安全自嗨说明框（无论展开或折叠）及默认留白页说教文案。

## 8. 提交前审查与门禁清单

| 检查维度 | 必过要求 |
| --- | --- |
| 模块边界 | 未向 `extension/meta-session-transport.mjs` 追加 V2 业务；超 1,500 行 / 50 KB 预警模块已按业务子域拆分为深模块 |
| 错误与诊断 | 传输 handler 无裸 `throw`，失败归一化为 `Failure` 并写入白名单诊断；写后回查未以 `acknowledged && status === undefined` 放行 |
| 通道与防重 | 双通道未混用或静默降级；配置不可读返回 `CONFIG_UNAVAILABLE`；未知态 fail-closed |
| 契约与验活 | 无硬编码 `doc_id`；新契约已通过 1 次最小 HAR 验活且无退役 `doc_id`；按角色/策略分流字段在 adapter、执行层与预检层三处均 fail-closed |
| 分页与编号 | 严格执行 `has_next_page === true` 与五项 ID 互证，无截断与回退 |
| 凭证与脱敏 | 会话凭证、临时 `token`（仅 `chrome.storage.session`）与密码零落盘泄露；所有文档与样本 100% 脱敏 |
| 视图层与文案（ADR-0011） | 冻结底层核心模块 `git diff` 为 `0`；100% 使用 `ui-src/` 开源组件离线编译至 `extension/ui-dist/`（符合 MV3 CSP 且 0 外网请求）；全站零副标题与零解释性注释小字 |
| 门禁命令 | `node scripts/check.mjs --unit-only`（含 5 类静态门禁 + 全量单测）退出 `0`；涉及浏览器交互时全量 `node scripts/check.mjs` 退出 `0` |
