# Meta 资产工作台 V2 架构与文件索引

V2 工作台是零构建的 Chrome Manifest V3 纯本地扩展（目录 `extension/`），以当前登录的 **FB 账号**为中心统一承载 **BM 管理**、**公共主页管理**与**像素管理**三大业务域。[安装与使用说明](../README.md) · [Meta 协议与 Graph 迁移参考](META-PROTOCOL-REFERENCE.md) · [V1 架构交接](HANDOFF-V1-ARCHITECTURE.md) · [业务术语表](../GLOSSARY.md) · [编码与架构规范](../CODING_STANDARDS.md) · [领域工程验收规则](agents/domain.md#工程验收规则) · [现网抓包手册](agents/live-capture-playbook.md) · [V2 规格](../.scratch/v2-workbench/spec.md) · [任务清单](../.scratch/v2-workbench/ticket-breakdown.md)

## 1. V2 架构演进与核心机制

### 1.1 四入口默认留白壳层与动态上下文

- **纯黑白暗黑 4 入口**：左侧固定导航收敛为「仪表盘（`#nav-dashboard`）/ BM 管理（`#nav-bm`）/ 主页管理（`#nav-page`）/ 像素管理（`#nav-pixel`）」，左下角常驻账号状态卡（`#sidebar-identity-card`），彻底取消 V1 的全局 A/B 端切换与单一 **BM** 锁定（见 [ADR-0006](adr/0006-v2-shell-and-multi-scope-serial-queue.md)）。
- **默认留白与按需更新**：三张资产页（BM 管理、主页管理、像素管理）初次进入均保持默认留白与零自动业务请求，仅在操作员通过右上角「更新」浮层确认范围后按需拉取。
- **动态上下文推导**：[session.mjs](../extension/session.mjs) 提供 `deriveBmContext(context, bmId, { role })`、`deriveAccountContext(context)`（固定 `scopeId: 'ACCOUNT'`，用于 **BM 接入**）与 `derivePersonalContext(context)`（固定 `scopeId: 'PERSONAL'`，用于**公共主页**个人批量授权）。跨多个来源 **BM** 勾选像素发起**像素分享**时，自动按来源 **BM** 拆分为独立串行批次。

### 1.2 多作用域分级串行队列与两级熔断

- **多作用域串行队列**：[batch-queue.mjs](../extension/batch-queue.mjs) 将持久化与互斥锁作用域扩展为 `mode + accountId + scopeId`（`scopeId` 为具体 `bmId`、`ACCOUNT` 或 `PERSONAL`），不同作用域独立持锁串行执行，同作用域在多标签页下通过 Web Locks API 互斥。
- **分级串行节流（`QUEUE_POLICIES`）**：

| 队列类型（`kind`） | 作用域 `scopeId` | 随机间隔 | 单批上限 | 业务说明 |
| --- | --- | --- | --- | --- |
| `share`、`assign` | 具体 `bmId` | 2–5 秒 | 无硬上限 | **像素分享**、**广告账户分配**（沿用 [ADR-0003](adr/0003-serial-queue.md)） |
| `bm_connect` | `ACCOUNT` | 2–5 秒 | 100 项 | **BM 接入**（邀请令牌仅驻留 `chrome.storage.session` / 内存） |
| `bm_remove_ad_account` | 具体 `bmId` | 2–5 秒 | 50 项 | 移除**共享广告账户**访问权限（保护**自有广告账户**） |
| `bm_invite`、`bm_remove_member` | 具体 `bmId` | 5–12 秒 | 15 项 | **BM** 成员授权邀请（`EMPLOYEE`/`ADMIN`）、移除管理员/取消邀请 |
| `bm_add_page` | 具体 `bmId` | 5–12 秒 | 15 项 | **BM** 增加**公共主页**（**归属认领** / **访问权限申请**，先经 3 跳解析） |
| `page_auth` | `PERSONAL` | 5–12 秒 | 15 项 | **公共主页**个人批量授权（单批受权人 `≤ 5`、默认**主页全部管理权限**） |

- **两级故障停发与安全引导**：
  - `RATE_LIMITED` 维持 `mode + accountId + scopeId` 局部隔离暂停，尊重 `retryAt`；
  - `SECURITY_CHALLENGE`（含 `2136001`）、`AUTH_EXPIRED`、`LOGIN_REQUIRED` 升级为**账号级安全熔断**（`mode + accountId`），联动暂停同一 **FB 账号**下所有作用域待发队列，并在 `verify()` 重新核验成功后清理（见 [ADR-0006](adr/0006-v2-shell-and-multi-scope-serial-queue.md) · [ADR-0007](adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md)）。
  - 右侧悬浮操作记录抽屉 [ops-drawer.mjs](../extension/ui/ops-drawer.mjs) 聚合当前账号下全部作用域批次，支持暂停/重开自动回挂/继续/回查/放弃，并使用纯 DOM 白名单链接（仅限 `https://business.facebook.com/` 与 `https://www.facebook.com/`）引导人工前往 Meta 原生页完成 2FA 验证。
  - **受控插件内 6–8 位人工验证码闭环（Wave 9B–9D）**：当 `2136001` 返回有效 `encrypted_context` 时，通过纯内存 Vault 与 [verification-drawer.mjs](../extension/ui/verification-drawer.mjs) 支持 `EMAIL` 主渠道、`WHATSAPP`/`SMS` 多方式切换及前向兼容 `TOTP`；`PASSKEY`、CAPTCHA 或 `/checkpoint` 一律 fail-closed 降级 Meta 原生页；错满 3 次硬熔断销毁挑战并清空内存密码；验过自动精准清理 `SECURITY_CHALLENGE` 停止位并原样重试被拦项（`requeueChallengeItemAndResume`），批次 `finished` 终态自动切回个人主号（见 [ADR-0007](adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) 2026-12 Wave 9B–9C 修订）。

### 1.3 双轨编号互证与纯本地密码信封

- **双轨编号五项互证**：`assertFiveWayAssetIdentity()`（位于 [session-base.mjs](../extension/transports/session-base.mjs)）强制校验「**FB 账号** + 所属范围 + 资产类型 + 业务编号（或**主页公开编号**）+ 内部对象编号（或**主页内部编号**）」。**BM** 增加**公共主页**在写入前必须完成 3 跳只读解析，严禁将外部 Profile ID 充当内部 Page ID 透传写入（见 [ADR-0007](adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md)）。
- **纯本地 `#PWD_BROWSER:5` 与受控例外**：[password-envelope.mjs](../extension/transports/password-envelope.mjs) 通过 WebCrypto（AES-256-GCM + 本地 Curve25519）生成密码信封，拉取公钥强制 `credentials: 'omit'` 并在 `finally` 清零明文与密钥缓冲。「记住密码」默认关闭，仅在操作员主动勾选时写入独立私有键 `page.auth.remembered-password.v1.<accountId>`，支持一键清除并在存储异常时 fail-closed 返回 `CONFIG_UNAVAILABLE`（见 [ADR-0008](adr/0008-local-password-envelope-and-controlled-remember-exception.md)）。

### 1.4 双通道隔离与契约现状

- **双通道严格隔离**：Browser Session（[session-contracts.json](../extension/config/session-contracts.json)）与 Official Graph `v24.0`（[live-reads.json](../extension/config/live-reads.json)、[live-writes.json](../extension/config/live-writes.json)）共享统一操作名与 [ContractTransportAdapter](../extension/contract-adapter.mjs)，但传输与凭证来源完全隔离，禁止隐式降级或混用（见 [ADR-0002](adr/0002-operation-identifiers.md) · [ADR-0004](adr/0004-browser-session-transport.md)）。
- **当前已验活契约范围**：`session-contracts.json` 已登记 24 项读操作（`verifyIdentity`、`listPixels`、`listAdAccounts`、`checkShareSource`、`checkShareTarget`、`readShareEvidence`、`listPendingAgreements`、`listAgreementAssets`、`readAgreementStatus`、`readReceiverPermissions`、`readAssignmentAccount`、`readAssignmentRelation`、`listBusinesses`、`readSelfBusinessUsers`（`GET /v18.0/me/business_users` 权威映射当前登录账号在各关联 BM 下的 `BusinessUser.id`、邮箱与姓名，含 5 分钟按 `${accountId}:${revision}` 隔离的纯内存短时缓存与 `onAuthFailure` 失效）、`listBmPeopleAndInvites`（GraphQL 首页直出 + 多页续页，对齐原生 `orderBy: 'MOST_RECENTLY_CREATED'`/`first: 10`/`__comet_req=11`/`__crn` 并支持 Relay `@defer` 多段 NDJSON 合并，兼容 SSR）、`listBmAdAccounts`、`readBmInvitation`、`resolveBmPage`、`listPages`、`readPageAdsEligibility`（以 `AccountQualityUserPagesWrapper_UserPageQuery` 为个人/全量主页主数据源、`AccountQualityBusinessAdvertisingIssuesQuery` 补充未覆盖 BM，彻底剔除速推帖子逻辑并支持 `APPEAL_REJECTED`）、`readPageAdminPermissions`、`resolvePageTargetUser`、`readTwoStepChallenge`、`listTwoStepMethods`）与 20 项写操作（`sharePixel`、`acceptAgreement`、`assignPixel`、`acceptBmInvitation`、`inviteBmMember`、`cancelBmInvite`、`removeBmMember`、`requestBmAdAccountAccess`、`claimBmAdAccount`、`removeBmAdAccount`、`claimBmPage`、`requestBmPageAccess`、`switchPageProfile`、`reauthPagePassword`、`invitePagePersonalAdmin`、`cancelPageAdminInvite`、`removePagePersonalAdmin`、`removePagePartnerBm`、`sendTwoStepCode`、`validateTwoStepCode`）。其中 15 项 `BM_SESSION_OPERATIONS`（含 `readSelfBusinessUsers` 权威自身 `BusinessUser.id` 识别；`inviteBmMember` `EMPLOYEE` 已迁 `graph.facebook.com/v25.0`、`ADMIN` 保留完整 10 项 `task_id` BizKit 路径；`cancelBmInvite` 已迁 `graph.facebook.com/v19.0` `POST method=delete`；`readBmInvitation`/`acceptBmInvitation` 走 BigPipe SSR + 表单 POST；`removeBmMember` 含敏感操作预审、`NONE` 直接移除与 `ADDITIONAL_ADMIN_APPROVAL` 双人审批流 `RequestBusinessRemoveUserReviewMutation`；`requestBmAdAccountAccess`/`claimBmAdAccount` 支持 BM 申请访问或获取广告账户归属权；`removeBmAdAccount` 含 16 位入参/14 位 `removed_admarket_id` 双 ID 判据）、工作台现用**公共主页**操作（含 CAA 密码公钥解析、投放资格核验、个人批量授权、待处理邀请撤销及 `#PWD_BROWSER:5` 保护下的个人管理员/合作 BM 移除）及 4 项受控 6–8 位安全验证码操作 `TWO_STEP_SESSION_OPERATIONS`（见 [ADR-0007](adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) 2026-12 Wave 9B–9C 修订）均已真机解锁；`classifyMetaError` 在回落至 `ITEM_FAILED`/`READ_FAILED` 时脱敏透出平台数字错误码与安全摘要。

### 1.5 V2.1 全闭环重塑演进（2026-12）

- **三层抗 `doc_id` 腐烂与契约热自愈**：[docid-self-heal.mjs](../extension/transports/docid-self-heal.mjs) 实现 GraphQL `doc_id` 失效（`1675004`/`1675012`）后的不带凭证动态 bundle 嗅探自愈与热导入覆盖（拒绝 `RETIRED_DOC_IDS`），结合 `session-base.mjs` 脱敏错误分类，界面绝不裸露内部数字错误码（见 [ADR-0009](adr/0009-anti-docid-rot-and-in-extension-closure.md)）。
- **去工程化纯黑白灰壳层与非 UI 测试接缝**：正式运行默认锁定 `live` 模式，从仪表盘移除模式切换/通道徽章/预览 JSON 等研发控件，仅保留非 UI 自动化接缝 `globalThis.__WB_QA__`（`getState`、`setEnvironment`、`verify`、`navigate`）；侧栏保留「复制排障日志」脱敏导出；三张资产表统一配备固定底部分页栏（`20 / 30 / 50`，默认 `20`）与「名称 / ID」双行可复制单元格（BM 4 列、主页 4 列、像素 5 列），**账户权限**通过 [role-hierarchy.mjs](../extension/features/role-hierarchy.mjs) 按 `管理员 > 开发者 > 财务或广告专员 > 普通成员` 取最高等级纯中文展示（见 [ADR-0010](adr/0010-monochrome-product-shell-and-scoped-ops-records.md)）。
- **就地执行视图与三模块切割操作记录**：所有写操作确认后在当前抽屉就地切换为 [inline-execution.mjs](../extension/ui/inline-execution.mjs)（`全部 / 成功 / 失败 / 待核验` 筛选、单条 `↻ 刷新` / 重试、`完成` 收口）；废除主页管理窄抽屉竖排审计表；`#ops-drawer` 按 `BM 管理 / 主页管理 / 像素管理` 三模块切割并折叠 24 小时已完结归档。
- **三大插件内闭环能力补齐与授权简化**：
  1. **BM 增加广告账户**：[bm-add-ad-account.mjs](../extension/features/bm-add-ad-account.mjs) + [bm-ad-account-write-transport.mjs](../extension/transports/bm-ad-account-write-transport.mjs) 支持 `申请访问权限`（`完全管理` / `广告管理` / `仅查看`）与 `获取归属权`；BM 增加主页改为平级两选一（`获取归属权` / `申请访问权限`）；BM 成员邀请收敛为 `基本权限（普通成员）` / `完全控制（管理员）`。
  2. **公共主页移除个人管理员与合作 BM**：[page-admin-removal.mjs](../extension/features/page-admin-removal.mjs) + [page-admin-removal-transport.mjs](../extension/transports/page-admin-removal-transport.mjs) 在 `#PWD_BROWSER:5` 密码重验保护下支持移除非当前账号个人管理员与合作 BM（保护归属 BM 禁止误删）。
  3. **像素插件内直接接收**：[pixel-accept-transport.mjs](../extension/transports/pixel-accept-transport.mjs) 与 `pixel-management.mjs` 提供纯像素待接收协议「一键接收」闭环并立即回查逐像素权限。

---

## 2. V2 / V2.1 模块与入口完整索引

以下路径均相对 `extension/`：

### 2.1 壳层、会话与公共运行时

| 文件 | 核心导出 / 职责 |
| --- | --- |
| `manifest.json`、`icons/{16,32,48,128}.png` | MV3 声明、图标、权限（含 `storage`、`cookies`、`declarativeNetRequest`）与后台入口。 |
| `background.mjs`、`open-workbench.mjs` | `createWorkbenchLauncher(chrome)` 响应扩展图标点击打开或聚焦唯一工作台标签页。 |
| `workbench.html`、`workbench.mjs`、`shell.css` | V2 纯黑白暗黑 4 入口壳层、`NAV_ITEMS`、`buildDashboardDiagnosticsSnapshot()`、`start()`、账号状态卡与仪表盘脱敏摘要导出。 |
| `environment.mjs`、`session.mjs` | `createEnvironment()` 装入双通道与测试契约；`WorkbenchSession`、`normalizeBusinesses()`、`deriveBmContext()`、`deriveAccountContext()`、`derivePersonalContext()` 维护身份校验、单作用域与**账号级安全熔断**。 |
| `batch-queue.mjs`、`batch-persistence.mjs` | `QUEUE_POLICIES`、`openBatchQueue()`、`createBatchPersistence()`；支持多作用域串行队列、分级节流、写前落盘与跨标签页锁协调。 |
| `contract-adapter.mjs`、`contract-fields.mjs` | `ContractTransportAdapter`、`RETIRED_DOC_IDS`、`TWO_STEP_SESSION_OPERATIONS`、`sessionOperations`、`validFields()/mapFields()`。 |
| `runtime-config.mjs`、`public-graph.mjs`、`graph-transport.mjs` | `setGraphConnection()/getGraphConnectionInfo()/clearGraphConnection()`、`createRuntimeTransport()`、`createGraphTransport()`（Official Graph `v24.0` 通道）。 |
| `net-rules.mjs`、`session-provider.mjs`、`session-diagnostics.mjs` | `ensureMetaNetRules()`（5 条 DNR 动态请求头规则，含 `graph.facebook.com`）、`createSessionProvider()`（纯内存 `c_user`/BM 会话令牌提取与风控页检测）、`recordDiagnostic()/buildSanitizedDiagnosticsSummary()`（白名单脱敏诊断环形缓存）。 |
| `task-scheduler.mjs` | `createBudgetYielder()`；全量分页与长列表构建时的主线程预算让出调度器。 |
| `meta-session-transport.mjs` | V1 像素 Browser Session 传输实现（`createMetaSessionTransport()`，V2 起冻结新增业务）。 |
| `config/*.json` | `session-contracts.json`、`live-reads.json`、`live-writes.json`、`authorization.json`、`fixture.json`（外置契约与授权声明，见 [CONTRACTS.md](../extension/CONTRACTS.md)）。 |

### 2.2 V2 传输层与密码封装（`extension/transports/`）

| 文件 | 核心导出 / 职责 |
| --- | --- |
| `transports/session-base.mjs` | V2 公共会话请求基座：导出 `ADS_GRAPH_ORIGIN`、`BIZ_GRAPHQL_URL`、`SECURITY_REAUTH_CODE`（`2136001`）、`RATE_LIMIT_CODES`、`GLOBAL_STOP_CODES`、`isNumericId()`、`parseJsonBody()`、`normalizePageInfo()`、`withRetryAfter()`、`httpStop()`、`hasReauthChallenge()`、`pickPriorityMetaError()`、`classifyMetaError()`、`isFailureRecorded()`、`markFailureRecorded()`、`normalizeTransportFailure()`、`assertFiveWayAssetIdentity()`。 |
| `transports/bm-session-transport.mjs` | `createBmSessionTransport()`、`extractBmPeoplePreload()`、`BIZ_ORIGIN`、`B_GRAPH_ORIGIN`；承载 **BM** 列表分页、**BM 接入**邀请读取/接受、成员权限邀请/移除、共享广告账户移除及 **BM** 增加**公共主页** 3 跳解析与归属认领/访问权限申请。 |
| `transports/page-session-transport.mjs` | `createPageSessionTransport()`、`extractPageAdminPermissionsPreload()`、`WWW_ORIGIN`、`PAGE_PROFILE_ACCESS_URL`；承载个人**公共主页**全量分页、受权人解析、主页身份切换、密码重验、个人批量授权、管理员名册与撤销待处理授权。 |
| `transports/password-envelope.mjs` | `encryptPasswordEnvelope()`、`fetchMetaPasswordPublicKey()`、`extractPasswordPublicKey()`、`rememberedPasswordKey()`、`createRememberedPasswordStore()`、`REMEMBERED_PASSWORD_KEY_PREFIX`；实现纯本地 WebCrypto `#PWD_BROWSER:5` 加密与受控「记住密码」隔离存储。 |
| `transports/two-step-verification.mjs` | `extractTwoStepChallengePayload()`、`createTwoStepChallengeVault()`、`createTwoStepVerificationTransport()`、`createTwoStepFixtureStore()`；承载 `2136001` 纯内存挑战 Vault（5 分钟 TTL、按 `accountId` + `revision` 隔离、切号/失效主动 `purgeForAccount`/`purgeStale` 清理）、`callChallengeGraphql` 请求后身份复核、多验证方式读取、验证码发送与 6–8 位数字校验（错 3 次硬熔断、`www`/`biz` 双端自动路由及零外泄）。 |
| `transports/docid-self-heal.mjs` | `CONTRACT_OVERRIDES_STORAGE_KEY`（`meta.workbench.contract-overrides.v1`）、`isValidDocId()`；实现三层抗 `doc_id` 腐烂（GraphQL 失败不带凭证 bundle 嗅探自愈、覆盖热导入/持久化及 `RETIRED_DOC_IDS` 拦截）。 |
| `transports/bm-ad-account-write-transport.mjs` | BM 增加广告账户写传输（`requestBmAdAccountAccess` / `claimBmAdAccount`），覆盖分级访问权限与不可逆归属认领。 |
| `transports/bm-graph-member-transport.mjs` | V2.2 Browser Session 专属 `graph.facebook.com` 深模块（`callWebGraph`、`inviteBmMember` `EMPLOYEE` Graph / `ADMIN` BizKit 守护、`cancelBmInvite` `v19.0` `POST method=delete`，严格隔离于 `graph-transport.mjs`）。 |
| `transports/page-admin-removal-transport.mjs` | 公共主页移除个人管理员与合作 BM 写传输（`removePagePersonalAdmin` / `removePagePartnerBm`）。 |
| `transports/pixel-accept-transport.mjs` | 像素共享协议插件内直接接收写传输（`acceptAgreement`）。 |

### 2.3 V2 通用 UI 与功能工作台（`extension/ui/` & `extension/features/`）

| 文件 | 核心导出 / 职责 |
| --- | --- |
| `ui/ops-drawer.mjs` | `createOpsQueueAggregator()`、`createOpsDrawer()`；右侧悬浮操作记录抽屉，聚合当前 `mode + accountId` 下全部作用域队列、状态角标与纯 DOM 白名单原生设置引导链接。 |
| `ui/verification-drawer.mjs` | `createVerificationDrawer()`；6–8 位安全验证码输入抽屉，支持多渠道切换（`EMAIL`/`WHATSAPP`/`SMS`/`TOTP`）、错 3 次锁死熔断、提交前立即清空 DOM 输入与 `PASSKEY`/CAPTCHA 原生降级锚点。 |
| `ui/controls.js`、`ui/batch-progress.mjs`、`ui/flows.css` | 通用 DOM 构造 `el()`、抽屉容器 `openDrawer()`、队列进度绑定与 V2 流程样式。 |
| `ui/inline-execution.mjs` | `mountInlineExecutionView()`；提交后在当前抽屉就地切换实时进度与结果明细（`全部 / 成功 / 失败 / 待核验`、单条 `↻ 刷新` / 重试与 2FA 唤起）。 |
| `ui/table-pagination.mjs` | `createTablePagination()`、`PAGE_SIZE_OPTIONS`（`20 / 30 / 50`，默认 `20`）；三张资产表统一底部分页栏与本页/全选联动。 |
| `features/registry.json` | 注册全部工作台功能模块及测试契约。 |
| `features/role-hierarchy.mjs` | `ROLE_TIERS`；按 `管理员 > 开发者 > 财务或广告专员 > 普通成员` 取最高等级纯中文展示。 |
| `features/bm-add-ad-account.mjs` | `createBmAddAdAccountController()`；BM 增加广告账户核对、分级权限与归属权认领队列控制器（`bm_add_ad_account`）。 |
| `features/page-admin-removal.mjs` | `createPageAdminRemovalController()`；公共主页个人管理员与合作 BM 移除控制器（含当前账号/归属 BM 防护与 `#PWD_BROWSER:5` 重验）。 |
| `features/pixel-management.mjs`、`features/pixel-workbench.mjs`、`features/pixel-management.contracts.json` | V2 统一像素管理入口：整合留白按需更新、**像素分享**（跨来源 BM 拆批与 4 态预检）、**共享协议**待接受核验、**广告账户分配**与分享查询（复用 `asset-list.mjs`、`share-*`、`accept-*`、`assign-*`、`receiver-permissions.mjs`、`asset-lookup-*`）。 |
| `features/bm-management.mjs`、`features/bm-workbench.mjs`、`features/bm-fixtures.mjs`、`features/bm-management.contracts.json` | V2 **BM 管理**工作台：留白按需拉取、**BM 接入**（链接解析/去重/重开自动回挂）、成员「增加授权」、增加**公共主页**（双轨 ID 互证、**归属认领**/**访问权限申请**、2FA 引导）、「删除授权」（保护当前账号与**自有广告账户**）与完整脱敏测试夹具。 |
| `features/page-management.mjs`、`features/page-workbench.mjs`、`features/page-fixtures.mjs`、`features/page-management.contracts.json` | V2 **主页管理**工作台：留白按需全量分页（双轨 ID 分列）、个人「批量授权」（`openAuthDrawer`、`#PWD_BROWSER:5` 重验、`2136001` 熔断）、四段「管理员列表」与撤销待处理授权、「权限变更记录」纯**本地脱敏变更流水**与脱敏夹具。 |

---

## 3. V2 全部存储键清单

下表中 `<scope>` 展开为 `<mode>.<accountId>.<scopeId>`，其中 `<mode>` 为 `live` 或 `fixture`，`<accountId>` 为当前 **FB 账号**数字 ID，`<scopeId>` 为 `<bmId>`、`ACCOUNT` 或 `PERSONAL`。

| 实际键名 | 存储介质 | 内容与安全边界 |
| --- | --- | --- |
| `pixel.workbench.environment.v1` | `chrome.storage.local` | `{mode, identity, scenario}`；工作台运行模式与测试样本选择。 |
| `meta.workbench.contract-overrides.v1` | `chrome.storage.local` + `localStorage` | V2.1 契约热覆盖存储键（保存动态嗅探自愈或热导入的 GraphQL `doc_id` / `friendlyName` 覆盖项，拒绝 `RETIRED_DOC_IDS` 与非法结构）。 |
| `pixel.workbench.graph.v1` | `chrome.storage.local` | Official Graph `v24.0` 外置连接配置（仅受信任扩展上下文读写）。 |
| `pixel.batch.v1.<scope>.<kind>.<batchId>` | `chrome.storage.local` + `localStorage` | 多作用域串行批次持久化记录（含 `share`、`assign`、`bm_connect`、`bm_invite`、`bm_remove_member`、`bm_remove_ad_account`、`bm_add_page`、`page_auth`）。严禁写入明文 `token` 或密码。 |
| `pixel.batch.v1.<scope>.<kind>.ids` | `chrome.storage.local` + `localStorage` | 同作用域下持久化批次 ID 列表。 |
| `pixel.platform-wait.v1.<scope>.<kind>` | `chrome.storage.local` + `localStorage` | 对应操作队列的平台限流暂停原因与 `retryAt`。 |
| `pixel.source-restriction.v1.<scope>.share` | `chrome.storage.local` + `localStorage` | 来源 BM 分享限制状态（须经 `checkShareSource` 核实后解除）。 |
| `pixel.session-stop.v1.<scope>.wait` / `.verification` / `.last` | `localStorage` | 单作用域平台限流等待、待核验原因与跨标签页同步暂停事件。 |
| `pixel.session-stop.v1.<mode>.<accountId>.__ACCOUNT_GLOBAL__.verification` / `.last` | `localStorage` | **账号级安全熔断**全局暂停键（由 `SECURITY_CHALLENGE` / `AUTH_EXPIRED` / `LOGIN_REQUIRED` 触发，联动暂停同账号下所有作用域队列，`verify()` 核验成功后清除）。 |
| `bm.connect.session-tokens.v1.<accountId>` | `chrome.storage.session` | **BM 接入**临时邀请 `token`（按 `itemKey` 索引，Node 单测回退进程内存 `Map`）；纯会话内存存储，严禁落盘至 `localStorage`、`chrome.storage.local` 或批次记录，单项完成或批次终止/放弃即清。 |
| `page.auth.remembered-password.v1.<accountId>` | `chrome.storage.local` | **受控例外键**（见 [ADR-0008](adr/0008-local-password-envelope-and-controlled-remember-exception.md)）：默认关闭，仅在操作员主动勾选「记住密码」时按账号隔离保存（支持时限制 `TRUSTED_CONTEXTS`），支持一键「清除已记住密码」，读写异常 fail-closed 返回 `CONFIG_UNAVAILABLE`。 |
| `page.audit.v1.<mode>.<accountId>` | `localStorage` | **公共主页**个人授权与撤销的**本地脱敏变更流水**（上限 200 条，零密码、零凭证）。 |
| `pixel.accept.v1.<scope>.<agreementId>` | `localStorage` | B 端共享协议接受记录、资产范围快照与逐像素核验结果。 |
| `pixel.workbench.view.<scope>` | `localStorage` | 最近打开的工作台导航入口记忆。 |
| `pixel.fixture.*`、`bm.fixture.v1.*`、`page.fixture.v1.*` | `localStorage` | 仅用于测试模式的本地脱敏样本状态（分享、接受、分配、BM 运维与主页授权夹具）。 |

---

## 4. 统一门禁与 9 组 Chrome 隔离 QA 索引

统一门禁入口为 [scripts/check.mjs](../scripts/check.mjs)（Windows 本机 Node 路径见 [本机环境说明](agents/local-env.md)）：

- `node scripts/check.mjs --static-only`：执行 5 类静态门禁扫描（`doc_id` 零硬编码、契约漂移、脱敏泄漏、Chrome QA 注册一致性、任务票 `## Comments` 完整性）。
- `node scripts/check.mjs --unit-only`：执行 5 类静态门禁扫描 + 全量单元测试（`node --test "tests/*.test.mjs"`）。
- `node scripts/check.mjs`：依次执行静态门禁 → 全量单元测试 → 全部 9 组 Chrome 隔离 QA（无外网、零脚本错误断言）。

| QA 脚本（`CHROME_QA_SCRIPTS`） | 覆盖范围 |
| --- | --- |
| [`qa/chrome-smoke.mjs`](../qa/chrome-smoke.mjs) | MV3 加载、图标聚焦、4 DNR 规则、4 入口壳层、账号状态卡、脱敏摘要 JSON、3 资产页留白与离线门禁。 |
| [`qa/chrome-queue.mjs`](../qa/chrome-queue.mjs) | 离线队列持久化、双宿主只读锁、关闭重开恢复、账号隔离、放弃与目标修正。 |
| [`qa/chrome-lookup.mjs`](../qa/chrome-lookup.mjs) | 像素管理留白按需拉取、分享查询、像素与广告账户业务编号筛选及分页完整度。 |
| [`qa/chrome-share.mjs`](../qa/chrome-share.mjs) | 5 像素 4 态预检、取消重开、经 `#ops-drawer` 暂停/重开恢复/继续与逐项回查。 |
| [`qa/chrome-accept.mjs`](../qa/chrome-accept.mjs) | 待接受核验拦截混合协议、按像素筛选、整份协议接受与逐像素权限回查。 |
| [`qa/chrome-assign.mjs`](../qa/chrome-assign.mjs) | 独立分配、已关联跳过、限流暂停、经 `#ops-drawer` 重开恢复与账户级熔断。 |
| [`qa/chrome-bm.mjs`](../qa/chrome-bm.mjs) | BM 管理留白更新、**BM 接入**（`token` 零落盘与重开自动回挂）、成员授权邀请、移除管理员/共享广告账户与脱敏摘要。 |
| [`qa/chrome-page.mjs`](../qa/chrome-page.mjs) | 主页管理留白全量分页（双轨 ID）、批量授权、`#PWD_BROWSER:5` 零明文与一键清除、`2136001` 熔断回挂、四段名册撤销与本地审计流水。 |
| [`qa/chrome-bm-add-page.mjs`](../qa/chrome-bm-add-page.mjs) | BM 增加主页门禁、风险提示、**归属认领**与**访问权限申请**、双轨 ID 互证、2FA 熔断重开恢复与脱敏摘要。 |

> [!NOTE]
> `qa/chrome-driver.mjs`（`withWorkbench()`、`waitFor()`）与 `qa/workbench-actions.mjs` 为 9 组 QA 脚本共享的驱动与控件辅助模块，不作为独立 QA 入口直接运行；详尽实测记录见 [Chrome 工作台验收](../qa/README.md)。

V2 / V2.1 核心单元测试位于 `tests/`：`v2-shell-dashboard`、`pixel-v2-workbench`、`session-base-and-retro`、`bm-transport-and-queue`、`bm-workbench`、`bm-remove-auth`、`bm-add-page-transport`、`bm-add-page-workbench`、`bm-live-unlock-contracts`、`page-transport-and-crypto`、`page-workbench`、`page-roster-and-audit`、`page-live-unlock-contracts`、`v2-code-review-fixes`、`wave6-code-review-fixes`、`wave7-p0-live-fixes`、`wave7-p1-performance`、`wave8-live-protocol-fixes`、`wave8-ui-fixes`、`wave85-live-fixes`、`wave86-self-business-user`、`wave9a-review-and-profile-ux`、`wave9b-two-step-transport`、`wave9b-two-step-ui-and-resume`、`wave9d-review-hardening-and-roster-ux`、`v21-docid-self-heal-and-2fa-ux`、`v21-monochrome-shell-pagination-and-roles`、`v21-ops-inline-and-three-modules`、`v21-bm-add-ad-account-and-page-removal`、`v21-pixel-direct-accept`、`check-gate`（全量测试清单以 `tests/*.test.mjs` 为准）。

V2.1 收官全量门禁结果（`node scripts/check.mjs`，总耗时 `102826 ms`，退出码 `0`）：5 项静态扫描全部 `findings: 0`，全量 `527` 项单元测试 `fail 0 / skip 0 / cancelled 0`，全部 9 组 Chrome 隔离 QA 均通过且 `HTTP(S) 请求 0，脚本错误 0`。
