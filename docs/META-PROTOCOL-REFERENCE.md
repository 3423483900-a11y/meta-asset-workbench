# Meta 协议契约、双通道对照与 Graph 迁移权威引用文档

> **文档状态**：主引用文档（2026-12-11 全新整理，100% 脱敏）。
> **定位**：取代已过期的 [FBSPIDER-REA-REPORT.md](FBSPIDER-REA-REPORT.md)（v1），整合 [FBSPIDER-REA-REPORT-v2.md](FBSPIDER-REA-REPORT-v2.md)（反证重跑复核，构建 `20261210-page-refresh-flash-web-d4058500bda7`，入口 `index.183aba61.js`）与本项目 V2.1 现网基线（[session-contracts.json](../extension/config/session-contracts.json)、[contract-adapter.mjs](../extension/contract-adapter.mjs)、[CODING_STANDARDS.md](../CODING_STANDARDS.md)、[GLOSSARY.md](../GLOSSARY.md) 及 [ADR-0001–0011](agents/domain.md)）。
>
> **证据等级标记**：**［实抓］**=CDP 真机抓包；**［静态］**=远端 bundle 逐字读码；**［现网基线］**=本项目已验活并入库契约；**［待验活］**=有静态依据但尚未在本项目做最小 HAR 实测。

---

## 1. 基线纠偏与冲突裁定（必读）

### 1.1 已推翻或修正的 v1 历史结论（E1–E8，严禁继续引用）

| 编号 | v1 旧结论（已作废） | 最新复核事实（v2） | 证据 |
| --- | --- | --- | --- |
| **E1** | 「`fbspider` 从不对像素使用 `agencies`」 | 错。远端 `lookupPixelById` 存在 `GET graph.facebook.com/v25.0/{pixelId}/shared_agencies?fields=id,name&limit=100`（带 `.catch(()=>null)` 容错），用于反查分享给了哪些合作方 BM | ［静态］ |
| **E2** | 「`getEAAGToken()` 有两个消费点」 | 错。`getEAAGToken()` 为**零调用死方法**；WhatsApp 创建逻辑内联抓取 EAAG。Browser Session 常规业务不依赖 EAAG，应使用 `EAAB` / `EAAI` / `session` | ［静态］ |
| **E3** | 「BizKit 基座固定 21 字段且 `__comet_req` 恒为 `1`」 | 错。现网实抓共 **31 字段**（含 `__bid`、`__hsdp`、`__hblp`、`__sjsp`、`__jssesw`、`__crn`、`av`、`__user` 等）；`__comet_req` 实测有 **`1` / `11` / `15`** 三种取值 | ［实抓］ |
| **E4** | 「`__crn` 必须与 `doc_id` 严格配套，否则报 `1357031`」 | 错，因果倒置。新构建 92 个去重 `doc_id` 中仅 14 处携带 `__crn`；`__crn` 是**新版 `/latest/` 页面路由上下文**，缺省仍可通，但携带不同路由可能改变返回视图 | ［静态］［实抓］ |
| **E5** | 「`doc_id ↔ friendly_name` 是一对一账本」 | 错。实测为**多对多**（同一 `doc_id` 在远端代码被挂了多个不同 `friendlyName`）；服务端以 `doc_id` 为解析主键，`friendlyName` 仅作日志/线索，不可单凭配对表反推语义 | ［静态］ |
| **E6** | 「`_callFlowletID` 与 `__crn` 同属必填请求参数」 | 误导。`_callFlowletID` 为链路/分流追踪参数（可省或填 `0`）；`__crn` 仅在需要特定 BizKit 设置页视图或特定 mutation 上下文时传入 | ［静态］［实抓］ |
| **E7** | 「三层架构从 SPA 开始」 | 缺第 0 层。凭证真正来源是 **Meta 页面 HTML 壳**（`/latest/settings/*` 内嵌 `DTSGInitData`、`LSD`、`SiteData`）；`__spin_b` 恒为 `"trunk"`，`jazoest` 不在 HTML 中必须由客户端现算 | ［实抓］ |
| **E8** | 「泛化 `ajax/bootloader-endpoint/` 是 EAAI 来源」 | 需按主机与模块参数区分：v2 实抓 `business.facebook.com/ajax/bootloader-endpoint/` 常规模块预加载 18 次均不含 `access_token`、`fb_dtsg` 或 `__spin_r`；而本项目 `session-provider.mjs` 指定的 `www.facebook.com/ajax/bootloader-endpoint/?modules=AdsCanvasComposerDialog.react&__a=1` 已于 2026-12-12 真机实测返回有效 `EAAI`、`fb_dtsg` 与 `lsd` | ［实抓］ |

### 1.2 v2 报告与本项目 `RETIRED_DOC_IDS` 的冲突裁定（防回退红线）

> [!CAUTION]
> `fbspider` 远端 bundle 虽仍保留部分历史 `doc_id`，但本项目真机已实测退役并写入 [contract-adapter.mjs](../extension/contract-adapter.mjs#L42-L46) 的 `RETIRED_DOC_IDS` 黑名单（[scripts/check.mjs](../scripts/check.mjs) 静态门禁强制拦截）。**任何时候都以本项目现网基线为准，严禁将已退役 `doc_id` 拷回 `session-contracts.json`。**

| 操作 / 查询 | v2 报告中 `fbspider` 残留值 | 本项目裁定与当前现网基线（[session-contracts.json](../extension/config/session-contracts.json)） |
| --- | --- | --- |
| `BizKitSettingsBusinessAssetsListPaginationQuery` | `24040566188906095`（**已列入 `RETIRED_DOC_IDS`**） | 继续使用本项目现网验活的 **`28742733598710547`**（见 [ADR-0005](adr/0005-browser-session-bizkit-dataset-semantics.md#L25)）；参考 v2 补齐 `assetFilters` 7 项状态枚举时需经现网对比验证 |
| `BizKitSettingsPeopleTableListPaginationQuery` | `26929347616691112`（**已列入 `RETIRED_DOC_IDS`**） | 继续使用本项目现网验活的 **`28178642815148308`** |
| `CometProfilePlusAdminPermissionsRootQuery` | `7549643858456643`（**已列入 `RETIRED_DOC_IDS`**） | 本项目 `readPageAdminPermissions` 已改用 **`ssr-preload`**（`GET /settings`） |
| 定位方法论 | 废除 chunk 行号定位 | 统一按**业务操作名 + 符号名 + 外置 `doc_id`** 定位；源码严守零硬编码 `doc_id`（[CODING_STANDARDS.md §4.1](../CODING_STANDARDS.md#L41-L45)） |

---

## 2. Graph API vs BizKit GraphQL：底层架构与业务操作对照

### 2.1 一句话本质

- **Graph API**（`graph.facebook.com`、`adsmanager-graph.facebook.com`）：**带 Token 的资源 API**，凭一方会话令牌（`EAAB` / `EAAI`）直接读写标准资产节点与边。
- **BizKit GraphQL**（`business.facebook.com/api/graphql/`，以及主页侧 `www.facebook.com/api/graphql/`）：**带浏览器会话的页面内网 API**，凭 Cookie + `fb_dtsg` + `lsd` + `jazoest` + `doc_id` 模拟在 Meta 网页后台特定路由上的按钮操作。
- **Business Graph 变体**（`b-graph.facebook.com/graphql`）：GraphQL 形态但走 `access_token={EAAB}` 放 body，无需 `fb_dtsg`/`lsd`/`__*` 基座（用于 BM 邀请接受等少量流程）。

### 2.2 十一维全量对照表

| 维度 | Graph REST（`graph` / `adsmanager-graph`） | BizKit / `www` GraphQL |
| --- | --- | --- |
| **主机域** | `graph.facebook.com`、`adsmanager-graph.facebook.com` | `business.facebook.com`、`www.facebook.com`（另 `b-graph.facebook.com` 变体） |
| **核心凭证** | `access_token`（`EAAB` / `EAAI`，query 或 body）；`EAAB` 须绑定当前 `c_user` | `Cookie` + `fb_dtsg` + `lsd` + 现算 `jazoest`；请求头 `X-FB-LSD` 必须等于 body `lsd` |
| **上下文绑定** | Token 自身携带主体与作用域；必要时通过 `.business({bmId})` 或 `business` 字段限定 BM | 必填 `av={uid}`、`__user={uid}`；BM 域必填 `__bid={bmId}` 标识作用域 BM |
| **版本演进** | URL 显式版本（`v16.0`–`v25.0`），同一 edge 在不同版本读写删行为可能不同（如 `assigned_users` 增 v18 / 删 v19） | 版本隐含在 `doc_id` 哈希中；Meta 前端发版可使旧 `doc_id` 失效（`1675004`/`1675012`） |
| **资产 ID 体系** | 对外**业务编号**（像素 `P1`、广告账户 `act_<C1>`、主页业务 ID） | 后台**内部对象编号**（像素须 `P1 ↔ OBJ1` 互证；主页须**主页公开编号 ↔ 主页内部编号**五项互证） |
| **错误壳与 HTTP 200** | 顶层 `{"error":{code, error_subcode, type, ...}}`；无 `error` 且有业务结果即成功 | **HTTP 200 不等于成功**；错误位于 `errors[]` / `data.errors[]`；需校验业务回执键且 `extensions.is_final !== false` |
| **响应投递模式** | 一次性完整 JSON + 标准 `paging.cursors.after` | 支持 **Relay `@defer` 增量分片**（多段 JSON / NDJSON，带 `path` 与 `$defer$` 标签）；需合并全部分片并以末片 `is_final === true` 为准 |
| **页面路由（`__crn`）** | 无此概念 | 新版 `/latest/` 路由标识；**非必填**（78/92 doc 不带），但携带不同路由可切换服务端返回视图 |
| **2FA（`2136001`）触发率** | **低**：不挂网页版 `SECURED_ACTION` 强校验；无权或受限时直接报 `code 10` / `200` | **高**：BM 增删成员、认领主页、申请资产、ProfilePlus 授权均易触发 `2136001` 或密码重验 |
| **经典页与新版页** | 与网页渲染壳无关 | 老版 `business.facebook.com/settings/` 已全局 **302 强制跳转** `/latest/settings/`（`bm_redirect_migration=true`），不存在可长期依赖的“老页面渲染壳” |
| **抗腐烂与维护机制** | 生命周期按年计，几乎零漂移 | 依赖 [ADR-0009](adr/0009-anti-docid-rot-and-in-extension-closure.md) 三层抗腐烂（Graph 减面 + 无凭证 bundle 嗅探自愈 + 覆盖热导入） |

### 2.3 为什么 `fbspider` 体感较少受 `doc_id` 腐烂与发版影响（架构事实）

1. **核心机制 1 —— 远端 SaaS 热更新，而非“本地老页面免腐烂”**：`fbspider` 远端 bundle 同样包含 100+ 硬编码 `doc_id`（且 13 天内即发生构建号漂移与 +40 KB 变更，部分旧 `doc_id` 已腐烂）；它通过远端 Web SPA 组装请求 + 本地扩展仅作 `EXECUTE_SCRIPT` 凭证/DNR 代理，在服务端静默更新 `doc_id`，使用户无感。
2. **核心机制 2 —— 高频标准操作走版本化 Graph REST**：读列表、像素分配广告账户、`business_users` 邀请、`client_ad_accounts` 移出、`v19.0/{id}` 删除等直接走 `EAAB`/`EAAI` + Graph REST，彻底绕开 `doc_id` 哈希与网页版 `SECURED_ACTION`。
3. **对本项目的架构定论（对齐 [ADR-0009](adr/0009-anti-docid-rot-and-in-extension-closure.md)）**：
   - 本项目坚持 **100% 纯本地零服务端 Chrome MV3 扩展**，不引入云端远端下发；
   - 因此采用**「BizKit GraphQL 做主底盘（承载网页专属能力）+ Browser Session 内 Graph REST 做减面优化（凡等价可替代的）+ 本地 bundle 动态自愈 + 全链路插件内 2FA 闭环」**的混合架构；
   - **双通道严格隔离不变**：Browser Session 内部用 `EAAB`/`EAAI` 调用 Graph REST 仍归属 `browser-session` 通道（[session-contracts.json](../extension/config/session-contracts.json)），严禁与 Official Graph `v24.0`（`live-reads.json` / `live-writes.json`）混用或静默降级。

---

## 3. 必须写入传输层的八条协议硬规则（R1–R8）

结合 v2 反证结论与 [CODING_STANDARDS.md](../CODING_STANDARDS.md)，所有 `extension/transports/*.mjs` 实现必须遵守：

| 编号 | 规则内容 | 工程依据 |
| --- | --- | --- |
| **R1** | **占位符解析失败必须阻断报错**，严禁把 `"undefined"` 拼进 `fb_dtsg`/`lsd`/token | 防止静默发送脏参数 |
| **R2** | **`jazoest` 永远由当前 `fb_dtsg` 现算**（`"2" + Σ charCode(fb_dtsg)`），不信任页面文本 | HTML 中无现成值［实抓］ |
| **R3** | **请求头 `X-FB-LSD` 必须与 body 中 `lsd` 完全一致** | 缺头或不一致会导致空 200［实抓］ |
| **R4** | **`__crn` 按路由场景按需传入，不作全局必填校验**；`_callFlowletID` 可省略或置 `0` | 92 doc / 14 crn［静态］ |
| **R5** | **BizKit 写回执须同时校验业务确认字段与 `extensions.is_final !== false`**；禁止仅凭 HTTP 200 或 `acknowledged && status === undefined` 放行 | 29 条实抓全部携带 `is_final` + [CODING_STANDARDS.md §2.4](../CODING_STANDARDS.md#L28-L30) |
| **R6** | **区分两套 API 的 HTTP 200 语义**：Graph 查顶层 `error`，BizKit 查 `errors[]`/`data.errors[]` 及业务节点；handler 严禁裸 `throw` | [CODING_STANDARDS.md §2](../CODING_STANDARDS.md#L19-L30) |
| **R7** | **BM 域 BizKit 请求必填 `__bid={bmId}`**，并与 `av`/`__user`、当前已核实 `c_user` 保持异步返回前后二次复核 | 29 条实抓 100% 绑定作用域 BM + [CODING_STANDARDS.md §6.5](../CODING_STANDARDS.md#L85) |
| **R8** | **读侧 GraphQL 必须兼容 Relay `@defer` 多段分片合并**，以末片 `extensions.is_final === true` 判定响应完整；若分页/分片不完整一律 fail-closed 标记未知或返回 `READ_FAILED` | 本轮实抓 8 种 `$defer$` 分片 + [领域分页规则](agents/domain.md#L27) |

---

## 4. 四大业务域协议参考矩阵（脱敏版）

### 4.1 像素管理域（Pixel / Dataset）

| 能力 | 推荐通道与端点 | 凭证 / 关键参数 | 现状与校验说明 |
| --- | --- | --- | --- |
| 像素基础信息与归属 BM | Graph `GET graph.facebook.com/v25.0/{pixelId}?fields=id,name,owner_business{id,name}` | `EAAB` | ［静态/待验活］定位归属 BM |
| 查询像素已分享的合作方 BM | Graph `GET graph.facebook.com/v25.0/{pixelId}/shared_agencies?fields=id,name&limit=100` | `EAAB` | **v2 新发现［待验活］**；`fbspider` 中带 `.catch(()=>null)` 容错，须经最小 HAR 实测后再评估作为 `readShareEvidence` 快速补充路；未验活前维持 [ADR-0005](adr/0005-browser-session-bizkit-dataset-semantics.md) 严互证 |
| 查询像素已分配广告账户 | Graph `GET graph.facebook.com/v25.0/{pixelId}/shared_accounts?fields=id,account_id&limit=100&business={bmId}` | `EAAB` | ［现网基线］`account_id` 不带 `act_`；判定分配成功的唯一读侧回查标准 |
| 查询像素人员/伙伴/允许账户（单 BM 视角） | Graph `GET adsmanager-graph.facebook.com/v16.0/{pixelId}?fields=assigned_users.limit(100).business({bmId}){account_id,name},assigned_partners.limit(100).business({bmId}){...},permissible_ad_accounts.limit(100).business({bmId}){...}` | `EAAB` | ［静态］`.business({bmId})` 修饰符必需；缺修饰符在非 owner 视角下返回空数组 |
| BM 数据集资产表与 `P1 ↔ OBJ1` 互证 | BizKit `BizKitSettingsBusinessAssetsListPaginationQuery`（**本项目现网 `28742733598710547`**）+ `BizKitSettingsAssetStatusBannerQuery`（`27883096114632444`）+ 反向单查 `28567553616195545` | `session`（`fb_dtsg`/`lsd`/`jazoest` + `__bid`） | ［现网基线］`primary_container_id === P1` 强制五项互证；v2 提示新构建 `assetFilters.ad_account_statuses` 带 7 项状态枚举（`ACTIVE`, `DISABLED`, `IN_GRACE_PERIOD`, `PENDING_CLOSURE`, `PENDING_RISK_REVIEW`, `PENDING_SETTLEMENT`, `UNSETTLED`），避免漏查高风险资产 |
| 像素跨 BM 分享写入 | BizKit `BizKitSettingsAddPartnerToAssetMutation`（主 `27839253259098711`，`tab: EVENTS_DATASET_AND_PIXEL`；备 `9104467643012543`，`tab: EVENTS_DATASET`） | `session` + `assetID={OBJ1}` + 4 项 `taskIDs` | ［现网基线］前置硬拦截 `sourceBmId === targetBmId`；`results` 不含 `FAILURE` 且 `is_final !== false` |
| 像素分配给广告账户 | Graph `POST graph.facebook.com/v25.0/{pixelId}/shared_accounts`（form: `business`, `account_id`） | `EAAB` | ［现网基线］写前幂等校验 + 写后回查 `shared_accounts` |
| B 端待接收与直接接收 | 读：BizKit `28742733598710547` + `28652392467728708`；写：Graph `POST /{agreementId}`（`request_status=APPROVE`） | 读 `session` / 写 `EAAB` | ［现网基线］V2.1 插件内直接接收并回查逐像素权限 |

### 4.2 BM 管理域（Business Manager）

| 能力 | 现网基线 | Graph / 演进对照 | 关键细节与约束 |
| --- | --- | --- | --- |
| BM 列表与自身 `BusinessUser.id` | Graph `GET /v16.0/me/businesses` + `GET /v18.0/me/business_users` | 已在 Graph | ［现网基线］令牌 `EAAI`（回退 `EAAB`）；`me/business_users` 为自身成员防误删权威源 |
| BM 广告账户列表 | Graph `GET /v16.0/{bmId}`（`owned_ad_accounts` + `client_ad_accounts`） | 已在 Graph | ［现网基线］区分**自有广告账户**与**共享广告账户** |
| BM 人员与待处理邀请名册 | BizKit `BizKitSettingsPeopleTableListPaginationQuery`（**本项目现网 `28178642815148308`**） | Graph `/{bmId}/business_users` + `system_users`（仅轻量查角色） | ［现网基线］完整名册保留 BizKit（含 `can_viewer_remove_result`、`pending_business_sars`、`is_last_mv4b_key_admin` 与 `@defer` 合并）；`__req` 为递增十六进制序号 |
| BM 接入（读邀请 + 接受邀请） | 读：`GET /invitation` SSR；写：`POST /business/invitation/login` 表单 | 备选：`POST b-graph.facebook.com/graphql`（`doc_id=6857625997606127`，`access_token={EAAB}` 放 body，`1690221/104004`=`already_member`） | ［现网基线］当前无 `doc_id` 腐烂风险，暂不盲切；邀请 `token` 仅驻留 `chrome.storage.session` |
| BM 成员邀请 | **已迁 Graph（`EMPLOYEE`）+ `ADMIN` 暂留 BizKit** | `EMPLOYEE`：`POST graph.facebook.com/v25.0/{bmId}/business_users`（`EAAI`）；`ADMIN`：`39532083969769717`（待补 `ADMIN` 实测） | ［现网基线］M2 实锤 `EMPLOYEE` 零 `2136001` 与 `PENDING_INTEGRITY_REVIEW`；`constants.graphRoles: ["EMPLOYEE"]` 显式守护 `ADMIN` 边界 |
| 取消 BM 待处理邀请 | **已迁 Graph REST** | `POST graph.facebook.com/v19.0/{pendingInviteId}`（`method=delete`，`EAAB`） | ［现网基线］M3 实锤 `success: true` 零 `2136001`，已移除 `9598002093655175` 静态依赖 |
| 移除 BM 管理员 | BizKit `23932916982960697` + 预审/双人审批 2 查询 | **暂缓迁 Graph（待 M4 可删测试成员验活）**：普通移除候选 `POST /v19.0/{businessUserId}` `method=delete`（`EAAB`） | ［现网基线］保留当前账号防误删与 `ADDITIONAL_ADMIN_APPROVAL` 保护 |
| 移除共享广告账户 | BizKit `24277713691817857` | **暂缓迁 Graph（待 M1 可删测试账户验活）**：候选 `POST adsmanager-graph.../v16.0/{bmId}/client_ad_accounts` `method=delete`（`EAAB`） | ［现网基线］严禁触碰真实广告账户 |
| BM 增加广告账户 | 申请访问：BizKit `23962130140039997`；获取归属权：Graph `POST /{bmId}/owned_ad_accounts` | 获取归属权已在 Graph；申请访问保留 BizKit | ［现网基线］与 `fbspider` 路线一致 |
| BM 增加公共主页 | BizKit 3 跳 `resolveBmPage` + `claimBmPage` / `requestBmPageAccess` | **保留 BizKit**（无等价 Graph 路径） | ［现网基线］严格遵循 [ADR-0007](adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) 双轨 ID 五项互证 |
| BM 等级与受限查询（扩展参考） | 未启用 | `POST business.facebook.com/business/adaccount/limits/?business_id={bmId}`（剥 `for (;;);` 前缀）与 `www` GraphQL `3920167502944037` | ［实抓/静态］若后续新增 BM 限额/受限列可直接复用 |

### 4.3 公共主页域（Page / ProfilePlus）

| 能力 | 现网基线 | 演进边界说明 |
| --- | --- | --- |
| 个人主页列表 | Graph `GET /v18.0/me/accounts`（`EAAI` 回退 `EAAB`） | ［现网基线］已在 Graph |
| 投放资格核验 | `www` GraphQL `AccountQualityUserPagesWrapper_UserPageQuery` + `AccountQualityBusinessAdvertisingIssuesQuery` | ［现网基线］仅 GraphQL 可用 |
| 管理员名册读取 | `GET /settings` `ssr-preload` | ［现网基线］无 `doc_id` 腐烂风险 |
| 个人批量授权 / 撤销 / 移除管理员 / 移除合作 BM | `www` GraphQL（`CometProfileSwitchMutation` + `#PWD_BROWSER:5` `ProfilePlusMarkReauthedMutation` + `ProfilePlus*Mutation`） | ［现网基线］Graph `POST/DELETE /{pageId}/assigned_users`（v18 增 / v19 删，`EAAB`）仅适用于部分 BM 托管主页，纯个人 ProfilePlus 易报 `code 10/200`，列为 Tier 2 仅按需实测评估，不替代 ProfilePlus 主链 |

### 4.4 受控插件内 2FA 闭环（`2136001` / `SECURED_ACTION`）

- **4 项统一契约**：`readTwoStepChallenge`、`listTwoStepMethods`、`sendTwoStepCode`、`validateTwoStepCode`（仅存在于 `RelayModern` GraphQL，[ADR-0007 Wave 9B](adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md#L20-L29)）。
- **合规边界**：`encrypted_context` 与 6–8 位人工手填验证码仅限纯内存 Vault（TTL 5 分钟、按 `accountId + revision` 隔离、错 3 次硬熔断）；仅 `PASSKEY`、CAPTCHA、Checkpoint（`190/459`）、无码渠道或锁定时 fail-closed 降级 Meta 原生页。
- **当前已知需补齐缺口（板块一待落地）**：
  1. 6 处漏接 `res.challenge` 的写/回查链路：`bm_connect`、`bm_invite`、`bm_remove_member`、`bm_remove_ad_account`、`bm_add_page` 回查（[bm-workbench.mjs](../extension/features/bm-workbench.mjs#L2641-L2648)）、`bm-add-ad-account.mjs`、`page-admin-removal.mjs`、`page_auth` 回查；
  2. 内存挑战 5 分钟 TTL 过期或重开标签页后，需支持在插件内「重新获取验证码」而不是直接退回原生链接。

---

## 5. 全量 44 项契约迁移分级总表（[ADR-0009](adr/0009-anti-docid-rot-and-in-extension-closure.md) 第 1 层基线）

| 分级 | 数量 | 操作清单 | 决策结论 |
| --- | --- | --- | --- |
| **已就位（Graph / Local / SSR / Form）** | 19 | 读：`verifyIdentity`、`listPixels`、`listAdAccounts`、`checkShareSource`、`checkShareTarget`、`readAssignmentAccount`、`readAssignmentRelation`、`listBusinesses`、`readSelfBusinessUsers`、`listBmAdAccounts`、`listPages`、`readBmInvitation`、`readPageAdminPermissions`；写：`acceptAgreement`、`assignPixel`、`claimBmAdAccount`、`acceptBmInvitation`、`inviteBmMember`（`EMPLOYEE` Graph / `ADMIN` BizKit 守护）、`cancelBmInvite`（Graph `v19.0` `POST method=delete`） | 已在 Browser Session 内完成 Graph 落地（经 `bm-graph-member-transport.mjs` 独立承载，严守双通道隔离） |
| **Tier 1 暂缓（待可销毁测试资产 HAR 验活）** | 2 | `removeBmAdAccount`（M1）、`removeBmMember`（M4，保留双人审批 BizKit 回退） | 票 04 按不触碰真实资产红线暂缓，维持现网 BizKit 路径 |
| **Tier 2（有条件评估，先 HAR 不盲迁）** | 3 组 | `/{pixelId}/shared_agencies`（`readShareEvidence` 快速补充读）、`/{pageId}/assigned_users`（BM 托管主页可选路）、`b-graph` 接受邀请 / Graph `business_users` 轻量回查 | 存在语义覆盖不全或需先验证可用性，列入二期或 `Out of Scope` |
| **Tier 3（明确保留 GraphQL）** | 19 | 像素数据集 6 项、BM 增加主页与广告账户申请 4 项、ProfilePlus 主页写/搜索 5 项、账号质量与 2FA 验证 5 项（含与 Tier 2 重叠的纯个人主页增删） | 已有反证或物理限制，靠三层 `doc_id` 自愈 + 全链路插件内 2FA 闭环保障体验 |

---

## 6. 按 `ask-matt` 推进的演进路线与最小 HAR 验活清单

### 6.1 推荐工作流（见 [.dsh/skills/ask-matt/SKILL.md](../.dsh/skills/ask-matt/SKILL.md)）

1. **阶段 0（事实门禁）**：先对下方 **Tier 1 最小验活项（M1–M5）**做 1 次脱敏真机抓包，确认现网状态码、响应体与审批错误结构（遵守 [live-capture-playbook.md](agents/live-capture-playbook.md)）。
2. **阶段 1–3（同一连续上下文窗口内完成）**：
   - `/grill-with-docs`：拍板 `removeBmMember` 双人审批回退边界、`inviteBmMember` 错误码映射、以及 6 处 2FA 漏接是否同批落地，修订 `ADR-0009` / `ADR-0007`；
   - `/to-spec`：固定以 `ContractTransportAdapter.execute()` + 无头 `*-workbench.mjs` 公共行为作为单一最高测试接缝，产出 `.scratch/<feature>/spec.md`；
   - `/to-tickets`：按垂直切片拆分独立票（`01` DNR + Graph 基座 → `02` `removeBmAdAccount`、`03` `cancelBmInvite`、`04` `inviteBmMember` → `05` `removeBmMember`；以及可并行优先的 `06` 全链路插件内 2FA 补齐）。
3. **阶段边界切换与执行**：`/to-tickets` 后 `/clear`，按票运行 `/implement`（内部驱动 `/tdd` + `/code-review` + `node scripts/check.mjs`）；全部完成后在同会话运行 `/retro` 固化防回归规则。

### 6.2 脱敏最小验活清单（所有 ID 与凭证使用占位符）

| 编号 | 最小验证请求 | 期望信号 | 判定目标 |
| --- | --- | --- | --- |
| **M1** | `POST adsmanager-graph.facebook.com/v16.0/{bm_id}/client_ad_accounts`（`method=delete&adaccount_id=act_{ad_account_id}&access_token=@EAAB@`） | 返回明确成功且 `listBmAdAccounts` 回查已移除 | 确认 `removeBmAdAccount` 迁 Graph 等价且不触碰自有账户 |
| **M2** | `POST graph.facebook.com/v25.0/{bm_id}/business_users`（`email={email}&role=EMPLOYEE\|ADMIN&access_token=@EAAI@`） | 返回纯数字邀请 `id` 且名册回查命中 `PENDING` / `PENDING_INTEGRITY_REVIEW`（票 04 M2 实测 `EMPLOYEE` 观测到 `PENDING_INTEGRITY_REVIEW`） | 确认 `inviteBmMember` 迁 Graph（`EAAI`）可用且观测拒绝错误码 |
| **M3** | `POST graph.facebook.com/v19.0/{pending_invite_id}`（`method=delete&access_token=@EAAB@`） | `{success: true}` 且名册回查已消失 | 确认 `cancelBmInvite` 迁 Graph 等价 |
| **M4** | `POST graph.facebook.com/v19.0/{business_user_id}`（`method=delete&access_token=@EAAB@`） | 普通 BM 成功移除；开启双人审批 BM 观测具体报错码 | 确认 `removeBmMember` Graph 优先 + 审批回退判据 |
| **M5** | `GET graph.facebook.com/v25.0/{pixel_id}/shared_agencies?fields=id,name&limit=100&access_token=@EAAB@` | 返回已分享合作方 BM 数组（验证权限与空结果语义） | 决定 `shared_agencies` 能否作为 `readShareEvidence` 快速读补充 |
| **M6** | `POST business.facebook.com/api/graphql/` + 现网 `28742733598710547` 对比带/不带 7 项 `ad_account_statuses` | 校验高风险资产是否补全且 `extensions.is_final === true` | 确认是否同步补齐 7 项状态枚举 |

### 6.3 诚实边界（尚未直证项）

1. `client_ad_accounts` DELETE（M1）、`v19.0/{businessUserId}` DELETE（M4）与 `inviteBmMember` `role=ADMIN` 尚未执行可销毁测试资产实测，故 M1/M4 维持 BizKit 且 `ADMIN` 暂留 BizKit；M0/M2(`EMPLOYEE`)/M3/M5/M6 已于票 04 实测闭环（M5 `shared_agencies` 仅作只读辅助线索、M6 保守维持 `assetFilters: {}`）。
2. `__rev` / `__hsi` / `__dyn` / `__csr` / `__usid` 客户端运行时生成算法未逆出，当前已知缺失可通、带齐更稳。
3. 远端 `fbspider` 新构建仅校验了主入口 `index.183aba61.js`，未全量拉取其余按需 chunk；后续仅按业务需求通过本项目现网抓包或 `docid-self-heal.mjs` 验证，不再以第三方构建作为唯一真源。
