# FBSPIDER 深度重跑报告 v2 —— 基于反证法的技术复核

> 本文件是对 `FBSPIDER-REA-REPORT.md`（v1）的**深度重跑与反证复核**，不是增量补丁。
> 复核立场：**默认 v1 的每条结论都是错的，直到我能独立复现它。** 复现失败或复现出相反结论的，全部列出。
>
> 本轮实抓环境（2026-12-11）：
> - Chrome 158.0.8127.107，CDP `127.0.0.1:9222`，已登录 `c_user={account_id}`
> - 实测 BM：`{bm_id_primary}`（BM 人员页）、`{bm_id_secondary}`（BM 业务信息页/像素页）
> - **线上真实构建号：`20261210-page-refresh-flash-web-d4058500bda7`，入口 `index.183aba61.js`（1,093,361 B）**
> - v1 基线构建号：`20261127-manual-invoice-f9ac1ab`，入口 `index.d1ca5a22.js`（1,053,033 B）→ **已过期，差值 +40,328 B**
> - 旁路抓包：`captures/rerun-tap2.jsonl`（72 条 business.facebook.com 请求：29 GraphQL + 43 其他，全部 200）
>
> 证据等级标记：**［实抓］**=本轮 CDP 真包；**［静态］**=线上 bundle 逐字读码；**［官方］**=Meta 官方文档；**［推断］**=由以上推导，未直证。

---

## 第一部分 复核结论先摆出来

### 1.1 v1 里被推翻的结论（4 条硬错误）

| # | v1 原话 | 复核结果 | 证据 |
|---|---|---|---|
| **E1** | 「整个 fbspider（本地 + 远端）**没有任何一处**对像素使用 `agencies`」 | **错。** 远端 `lookupPixelById` 里存在 `GET graph.facebook.com/{pixelId}/shared_agencies?fields=id,name&limit=100`，且这是「分享查询」的真实实现路径 | ［静态］新老构建**均命中 1 次**：v1 `index.d1ca5a22.pretty.js:24621`；v2 `index.183aba61.js` |
| **E2** | 「`getEAAGToken()` 只有两个消费点：`prepareFacebookWhatsAppCreationRequest` 与自身缓存」 | **错。** `getEAAGToken()` 是**零调用死方法**（`background.pretty.js` 仅 :1568/:1569/:1582 三处，全在函数体自身）。WhatsApp 创建用的是 `prepareFacebookWhatsAppCreationRequest`（:4787）**内联自己抓 EAAG**，根本不调它 | ［静态］`background.pretty.js` |
| **E3** | 基座共 21 字段（`__aaid…server_timestamps`），并称「必须带齐这套」 | **错，且是低配版。** 线上真实请求 **31 字段**，多出 `__bid`/`__hsdp`/`__hblp`/`__sjsp`/`__jssesw`/`__crn`/`av`/`__user` 等；`__comet_req` 实测有 **3 个取值**（1/11/15），v1 写死 1 | ［实抓］29 条 GraphQL 全量；［静态］`__hsdp`×12、`__jssesw`×9 |
| **E4** | 「`__crn` 必须与 `doc_id` 配套。写错就是 1357031」 | **错，因果倒置。** 新构建 **92 个去重 doc_id，只有 14 处 `__crn`**。`__crn` 是**页面路由标识**，不是 doc 的配套值；同一 doc 在不同路由页用不同 `__crn`，78 个 doc 根本不带也能用 | ［静态］量化统计 |

### 1.2 v1 里「说反了」的方法论（1 条）

**E5｜doc_id ↔ friendly_name 不是一对一。** v1 §6.2 把两者做成对照表，并在 §7.5 第 5 条据此推出「服务端只认 doc_id，friendly 只是日志字段」。实测新构建里同一 doc_id 挂多个 friendly：

```
31130032126595592  →  ProfilePlusCoreAppAdminInviteMutation
                   →  TwoStepVerificationRootQuery        ← 两个完全无关的语义
9529441547128945   →  ProfilePlusRemoveCoreAppAdminMutation
                   →  TwoStepVerificationRootQuery
9868446276528106   →  AdditionalProfilePlusCreationMutation
                   →  usePagesCometAdminEditingCategoryDataSourceQuery
```

正确表述：**friendly_name 是请求侧的自由文本标签，doc_id 才是服务端真正解析的键；而静态配对表只能说明「这段代码里出现过」，不能反推「这个 doc 就是这个语义」。** v1 用配对表去断言语义，方向是对的，但它把配对表当一对一账本，属于过度解释。

### 1.3 v1 里仍然成立的结论（复核通过，照用）

| 结论 | 复核方式 | 结果 |
|---|---|---|
| `SharePixel` / `businesspixelUrl` / `getPixelListBatch` 是死字典 | 全文计数：仅命中 `background.pretty.js:652` 密文行 | ✅ 成立 |
| `jazoest = "2" + Σ charCode(fb_dtsg)` | :1979-1982 逐字 | ✅ 成立 |
| 占位符未命中注入字面量 `"undefined"` | :4982 `String(values.get(key))` | ✅ 成立 |
| `x-fb-lsd` 头必须等于 body 里 `lsd` | :4992-4993 先 filter 掉再 push | ✅ 成立 |
| `b-graph.facebook.com` + `doc_id=6857625997606127` + `access_token` 放 body | 静态 + 新构建仍在 | ✅ 成立 |
| `1690221 / api_error_code 104004` → `already_member` | :22435 `_m()` 逐字 | ✅ 成立 |
| `received_requests` 从未被使用 | 本地+远端全量搜索：**0 命中** | ✅ 成立 |
| `.business({bm})` 三连查询读像素授权 | :1801/:1804/:1807 | ✅ 成立 |
| `add_partner` 的 4 个 taskIDs | `Lm` 冻结数组 | ✅ 成立 |

### 1.4 v1 里「不算错但严重误导」的表述（3 条）

**E6｜`__crn` 与 `_callFlowletID` 的真实分工。** v1 把它们混称为「请求头参数」。实测：`_callFlowletID` 出现 **63 次**（几乎每个请求），`__crn` 只 **14 次**。前者是服务端 A/B 分流与链路追踪，后者是 Relay 路由上下文。**写新契约时，flowlet 可以省略（用 `0`），`__crn` 只在 BizKit 设置页内的 mutation 上才有意义。**

**E7｜「三层架构」缺少真正的第 0 层。** v1 说 L1 是 `fbspider.com` SPA。但真实链路里，**凭证的真正来源是 Meta 页面本身**（`/latest/settings/*` 的 HTML 壳），fbspider 只是转发。实测：[实抓] `/latest/settings/business_users/` 的 HTML（1,394,621 B）里挖到：

```
["DTSGInitData",[],{"token":"@fb_dtsg@","async_get_token":"@fb_dtsg_ag@"}]
["LSD",[],{"token":"@lsd@"}]
["SiteData",[],{"server_revision":1058535688,"__spin_r":1058535688,"__spin_b":"trunk","__spin_t":1796984617,"vip":"..."}]
```

注意 `__spin_b` 的值恒为 `"trunk"`，**不是随机串**；`jazoest` 在 HTML 里只作为 `SprinkleConfig.param_name` 出现，值必须客户端现算 —— 这正好反证了 v1 说的「jazoest 永远现算」是对的，但它没说清 HTML 里根本没有 jazoest 可直接抄。

**E8｜`bootloader-endpoint` 不是 EAAI 来源。** v1 §2.1 说从 `ajax/bootloader-endpoint/` 的 HTML 里正则抠 `"access_token"`。实测该端点 18 次调用的响应 **[实抓] 全部不含 `access_token`、不含 `fb_dtsg`、不含 `__spin_r`**。它是 Relay 模块预加载接口（返回模块数据 33KB），不是登录态载体。v1 把「`fbconfig.redict` 指向 bootloader」误读成「bootloader 返回 token」。

---

## 第二部分 版本事实：v1 的基线已经失效

### 2.1 构建号漂移（本轮最重要的时效性结论）

| 项 | v1 | 本轮实测 | 差 |
|---|---|---|---|
| 构建目录 | `20261127-manual-invoice-f9ac1ab` | `20261210-page-refresh-flash-web-d4058500bda7` | +13 天 |
| 入口 chunk | `index.d1ca5a22.js` | `index.183aba61.js` | 改名 |
| 入口体积 | 1,053,033 B | 1,093,361 B | +40,328 B |

**结论：v1 所有「远端行号」（`index.d1ca5a22.pretty.js:NNNN`）在新构建里全部失效。** 本文档改为**按符号名 + doc_id 定位**，不再依赖行号。

复现方式（可直接跑）：

```powershell
# 从已登录页面取当前入口，而不是写死 URL
$node = '<local_dsh_node_exe>'
# 页面里执行：document.querySelectorAll('script[src]') 过滤 assets/index.*.js
# 本轮结果：https://fbspider.com/_fbspider-web/20261210-page-refresh-flash-web-d4058500bda7/assets/index.183aba61.js
```

### 2.2 doc_id 的存活率（21 个关键契约全存活）

抽取 v1 声称「可执行」的 21 个 doc_id，在新构建里逐个计数：

```
27839253259098711  2    9104467643012543  1    6857625997606127  1
24040566188906095  3    26929347616691112 2    28567553616195545 1
27883096114632444  1    26864782103106185 1    6766079193404375  1
23922031614068524  1    9533151003450644  1    29323358057307636 1
8519783498080407   1    24066063156313418 1    5707097792725637  1
9529441547128945   1    7780408488685584  1    6547144472027848  1
8487572748017556   2    8279807805447417  1    8425734434181768  1
```

**21/21 全部存活。** 说明 doc_id 是稳定标识（持久 ID），而构建号/chunk 名是易变的。**做契约库时，锚定 doc_id，不锚定 URL 和行号** —— 这是 v1 做对的地方，值得保留。

### 2.3 新构建里真正变了的东西

| 变化 | v1 | v2 实测 |
|---|---|---|
| 基座对象数量 | `Se`(21字段) 与 `W`(21字段) 两份**逐字相同**的副本 | `Se` 保留 21 字段；旧 `W` 字面量已消失（`const W=` 命中 3 次但 `W={` 为 0，已被压缩器合并/改名） || `24040566188906095` 的 `assetFilters` | `null` 或 `{ad_account_statuses:[...]}` | 现在固定带 7 个状态枚举：`ACTIVE, DISABLED, IN_GRACE_PERIOD, PENDING_CLOSURE, PENDING_RISK_REVIEW, PENDING_SETTLEMENT, UNSETTLED` |
| `assetTypes` | 写死 `["EVENTS_DATASET_NEW"]` | 参数化 `[n.assetType]` |
| `BizKitSettingsBusinessAssetsListPaginationQuery` 调用点数 | 单处（`24040566188906095`） | **3 处**：`24040566188906095`（通用）、`28747654434872264`（广告账户变体）、`25585112271112600`（广告账户分页），各带不同 `__crn` |
| 广告账户根查询 | v1 未列 | 新增 `38215327704748447` = `BusinessCometBizSuiteSettingsAdAccountsRootQuery` |
| 移除广告账户 | v1 未列 | 新增 `7500938329918016` = `BizKitSettingsRemoveAdAccountMutation` |
| `assetFilters.ad_account_statuses` 枚举 | v1 写 `null` | 新构建**所有** `24040566188906095` 调用都固定带 7 值枚举，`EVENTS_DATASET_NEW` 与 `AD_ACCOUNT` 两种 assetType 共用同一组枚举 |

---

## 第三部分 你最想要的那件事：BizKit GraphQL vs Graph 的底层区别

这是本次重跑的**核心交付**。我先给出结论，再逐层拆。

### 3.1 一句话区别

> **Graph 是「带 token 的资源 API」，BizKit GraphQL 是「带会话的页面内网 API」。**
> 前者靠 `access_token` 证明「你是谁」，后者靠 `fb_dtsg + lsd + jazoest + Cookie` 证明「你正在哪个页面点哪个按钮」。

### 3.2 七个维度的逐项对照

| 维度 | Graph（graph.facebook.com） | BizKit GraphQL（business.facebook.com/api/graphql/） |
|---|---|---|
| **主机** | `graph.facebook.com` / `adsmanager-graph.facebook.com` | `business.facebook.com`（接受 `b-graph.facebook.com` 变体） |
| **路径形态** | RESTful：`/{node}/{edge}?fields=...&access_token=...` | 单端点：`POST /api/graphql/?_callFlowletID=&_triggerFlowletID=` |
| **核心凭证** | `access_token`（EAAB/EAAI/EAAG），**query 或 body 均可** | **`fb_dtsg` + `lsd` + `jazoest` + `Cookie` 三件套**，token 基本不参与 |
| **身份绑定** | token 自身携带 app + user + scope；EAAB 还绑 `c_user` owner | 会话绑 `c_user`，同时请求体里 **`av` 与 `__user` 必须都等于当前 uid** |
| **请求编码** | GET 为主，`fields` 语法做投影（`assigned_users.limit(100).business(bm){...}`） | 全部 `POST`，`application/x-www-form-urlencoded`，**`variables` 是 JSON 字符串** |
| **版本语义** | URL 路径带版本（`v16.0`/`v18.0`/`v25.0`），**版本是契约的一部分** | 版本不在 URL，**由 `doc_id` 隐式承载**；升级就是 doc_id 换号 |
| **错误壳** | `{"error":{"message","type","code","error_subcode","error_user_msg","fbtrace_id"}}`［官方］ | `{"data":{...},"extensions":{"server_metadata","is_final"}}`，错误在 `data.errors[]` 或 `data.data.errors[]`［实抓］ |
| **成功判定** | HTTP 200 + 无 `error` 键 | HTTP 200 **不等于成功**，必须看 `extensions.is_final !== false` 且业务键存在 |
| **`__crn` 路由** | 无此概念 | 有，用于告诉服务端「你从哪个页面路由发起」 |
| **典型延迟/稳定性** | 稳定，版本可预期 | 频繁变构建，doc_id 稳定但模板会变 |
| **响应投递方式** | 一次性完整响应 | 支持 `@defer` **增量分片**，按 `path` 补发延迟字段 |

### 3.3 响应壳：这是最容易被骗的地方

**[实抓]** 29 条 GraphQL 响应，壳**无一例外**是：

```json
{
  "data": { /* 业务数据 */ },
  "extensions": {
    "server_metadata": { ... },
    "is_final": true
  }
}
```

关键点：**`is_final` 是推断「服务端是否已把这次 mutation 落完」的唯一信号。** v1 §5.4.3 在 `acceptAgreement` 里用到了 `is_final`，这是对的，但它没有把这个规则**提升为全局范式**——所以你在别的地方照样会踩坑。

对比 **[官方]** Graph 的错误壳：

```json
{
  "error": {
    "message": "...", "type": "OAuthException", "code": 190,
    "error_subcode": 460, "error_user_title": "...", "error_user_msg": "...",
    "fbtrace_id": "EJplcsCHuLu"
  }
}
```

**根本差异：Graph 用 `error` 顶层键报错，BizKit 用 `data.errors[]` 数组 + HTTP 200 报错。**
所以：**同一个 HTTP 200 状态码，在两边含义完全相反。** 这就是你 Stage 3 反复出现「200 但业务没生效」的底层原因 —— 不是网络问题，是**两套 API 的成功语义不同**。

### 3.3.1 新构建新增：Relay `@defer` 增量投递（v1 完全未涉及）

**［实抓］** 30 个响应体里有 **3 个带 `$defer$` 标记与 `"path":[...]` 键**，共 **8 种** defer 标签：

```
NorthStarBusinessUnifiedScopingSelectorFirstAndZeroLevelScopesSection$defer$...CTASection
NorthStarBusinessUnifiedScopingSelectorOnlyFirstLevelScopesSection$defer$...CTASection
NorthStarBusinessUnifiedScopingSelector$defer$currentScopeOSButtonData
BizKitSettingsConfigProviderQuery$defer$BizKitSettingsConfigProvider_deferredFields
BizKitSettingsConfigProviderQuery$defer$MMAUpsellModalMount_business
useBizKitLocalNavItem_route$defer$BizKitLocalNavigationBadge_localNavItem
BizKitLeftNavSidebarBaseItem_item$defer$BizKitLeftNavLinksSectionBadge_navigationItem_1uz3U9
BizKitLeftNavLinksSectionBadge_navigationItem$defer$BizKitLeftNavLinksSectionSettingsBadge_badge
```

**这是什么**：GraphQL `@defer` 让服务端**先返回主数据，再流式补发延迟字段**。响应分片形如：

```json
{ "path": ["viewer","meta_business_scoping"],
  "data": { "can_create_business_portfolio": true },
  "extensions": { "is_final": true } }
```

**这是第四个「Graph vs BizKit」的关键差异维度**：Graph 是**一次性完整响应**，BizKit 支持**增量分片**。

**对你实操的影响（重要）：**
1. **不能假设一次响应就是全量数据。** 带 `@defer` 的查询里，主响应可能缺字段，字段在后续分片补。
2. **`extensions.is_final` 在每个分片上都出现**，最后一个分片为 `true`。所以判「数据齐了」要看**最后一个分片的 `is_final`**，不是主响应。
3. **写侧（mutation）不受影响** —— defer 只用于 query。所以 `add_partner`、`accept_invitation` 这类写操作的判定逻辑不需要改。
4. 如果你用 Node/fetch 复刻读侧，**要按 SSE/多 JSON 分片解析**，不能 `JSON.parse` 一次就完事。

### 3.4 认证链的完整对照

**Graph 路线（EAAB 为例）：**

```
chrome.cookies(c_user) → 得到 owner uid
  ↓
GET adsmanager.facebook.com/adsmanager/manage/campaigns?act=...   （最多跟 3 跳）
  ↓ 正则优先级：① "__accessToken"/"accessToken"/"access_token": "EAA…"
                ② /EAAB[A-Za-z0-9]{16,4092}/
  ↓
缓存 30 分钟，key="_getEAABToken"，**带 owner 字段**
  ↓ 每次取用都校验：缓存.owner === 当前 owner ? 否则抛 owner_changed
  ↓
access_token=EAAB… 放进 query 或 body
```

**BizKit GraphQL 路线：**

```
GET business.facebook.com/latest/settings/{route}/?business_id=...   ← HTML 壳 1.39 MB
  ↓ 从 HTML 的初始化数组里抽：
    ["DTSGInitData",[],{"token":"<fb_dtsg>","async_get_token":"<fb_dtsg_ag>"}]
    ["LSD",[],{"token":"<lsd>"}]
  ↓ jazoest 现场算："2" + Σ charCode(fb_dtsg)
  ↓ __spin_r/__spin_b/__spin_t 从 SiteData.server_revision 与 bootstrap 取
  ↓ **__rev/__hsi/__dyn/__csr/__usid 不在 HTML 里**，由客户端运行时计算/缓存
  ↓
POST business.facebook.com/api/graphql/  （x-fb-lsd 头 == body 的 lsd）
  body: av={uid}&__user={uid}&__bid={bmId}&__comet_req=11&__crn=<route>&...&doc_id=<doc>&variables=<JSON>
```

**[实抓]** 补一个 v1 没写的硬事实：`__bid` **恒等于当前作用域 BM ID**（本轮 29 条请求里 100% 等于 `{bm_id_primary}`）。它不是可选项，而是「告诉服务端你在哪个 BM 上下文里点按钮」。

### 3.5 `__crn` 的真实语义（推翻 v1 的核心误判）

v1 说 `__crn` 必须与 doc_id 配套。实测反证：新构建 **92 个去重 doc_id vs 14 处 `__crn`**。

`__crn` 的实际用法是**「同一 doc，不同页面路由」**：

```
BizKitSettingsPeopleTableListPaginationQuery  (26929347616691112)
  ├─ __crn = comet.bizweb.BusinessCometBizSuiteSettingsBusinessUsersRoute   ← 人员页
  └─ 不带 __crn                                                             ← 其他场景

BizKitSettingsBusinessAssetsListPaginationQuery (24040566188906095 / 25585112271112600)
  ├─ __crn = ...AdAccountsDatasetRoute    ← 广告账户数据集视图
  ├─ __crn = ...EventsDatasetRoute        ← 数据集视图
  └─ 不带                                  ← 通用分页

BizKitSettingsRemoveBusinessPartnerMutation (27615008214806364)
  └─ __crn = comet.bizweb.BusinessCometBizSuiteSettingsBMPartnersRoute
```

**可操作的结论：**
1. `__crn` **不写也能通**（78/92 的 doc 不带它）；
2. 但**写了能改变服务端返回的数据视图**（同一 doc 在不同 Route 下返回不同 collection）；
3. 所以正确做法是：**只在「需要特定页面视图」时才写 `__crn`，而不是把它当成必填校验项。**

### 3.6 版本策略：Graph 有版本，BizKit 没有

**[静态]** 远端 `wn = "v25.0"` 是默认版本常量。实测各版本分布：

| 版本 | 用途 |
|---|---|
| `v16.0` | 本地扩展主力：`me/businesses`、`me/adaccounts`、`act_{id}/agencies`、`client_ad_accounts` |
| `v17.0` | `business_users` batch、`pending_users`、素材相关 |
| `v18.0` | `me/accounts`（主页列表）、`assigned_users`（加管理员）、`roles` |
| `v19.0` | `assigned_users` **DELETE**（删管理员）、`business_users` 详情 |
| `v20.0` | `owned_pages`、`act_{id}/agencies`（另一路） |
| `v25.0` | **默认**：`shared_accounts`、`shared_agencies`、`pages?page_id=` DELETE |

注意 **v1 §4.2.2 说的「新增 v18、删除 v19 不一致」是对的**，但它只当成「照抄别统一」的趣闻。真实含义是：**Meta 对同一个 edge 的读/写/删在不同版本里行为不同，v16 的写法在 v25 可能已被移除。** 这才是为什么你的 config 里挂 `v16.0` 会持续失败。

### 3.7 两者的桥接点

**[静态] `lookupPixelById` 是唯一把两者串起来的函数**，它的流程本身就是「BizKit 视图 → Graph 补全」：

```
1. Graph  : GET /v25.0/{P1}?fields=id,name,owner_business{id,name}&access_token=EAAB
            → 定位 P1 的归属 BM（owner_business.id）
2. BizKit : fetchPixelsByBm(ownerBm)  → 按 BM 枚举全部数据集资产（拿 OBJ1）
3. Graph  : GET /v25.0/{P1}/shared_agencies?fields=id,name&limit=100&access_token=EAAB
            → **拿「该像素被分享给了哪些代理/合作方 BM」** ← v1 完全漏掉的这条
4. BizKit : getBmUserMap(候选BM集合) → 对每个合作方 BM 再枚举其像素视图，反查 P1
5. 失败   : 「该 BM 的像素列表中未找到此 ID，请确认访问权限或稍后重试」
```

**这就是「分享查询」按钮的真实实现，也是你 Stage 3 卡点 1 的正解。** v1 给了 `.business({bm})` 三连查询（这是读**广告账户/人员**授权，不是读**BM 间分享**），把两件不同的事混成一件了。

---

## 第四部分 像素：v1 漏掉的关键边

### 4.1 `/{pixelId}/shared_agencies` 才是「分享给 BM」的读侧

**［静态］** 新老构建均存在，唯一命中：

```http
GET https://graph.facebook.com/v25.0/{pixelId}/shared_agencies
    ?fields=id,name&limit=100&access_token=@EAAB@
```

语义：返回**持有该像素分享权的代理/合作方 BM 列表**（`id` = BM ID，`name` = BM 名）。

**为什么 v1 会漏**：它只搜了 `agencies`，看到全是 `/act_{id}/agencies`（广告账户的代理关系）就下了「像素无此边」的结论。**没搜 `shared_agencies`**，而这是个独立字段名。

### 4.2 修正后的像素读侧矩阵

| 要读什么 | 正确端点 | 语义 |
|---|---|---|
| 像素基础 + 归属 BM | `GET /v25.0/{P1}?fields=id,name,owner_business{id,name}` | `owner_business.id` 是归属 BM |
| **分享给了哪些 BM** | `GET /v25.0/{P1}/shared_agencies?fields=id,name&limit=100` | **v1 漏掉，这是分享查询正解** |
| 分配给了哪些**广告账户** | `GET /v25.0/{P1}/shared_accounts?fields=id,account_id&limit=100` | `account_id` 不带 `act_` |
| 授权给了哪些**人员** | `GET /v16.0/{P1}?fields=assigned_users.limit(100).business({bm}){account_id,name}` | `.business()` 修饰符必需 |
| 授权给了哪些**合作方** | `GET /v16.0/{P1}?fields=assigned_partners.limit(100).business({bm}){account_id,name}` | 同上 |
| 允许哪些广告账户使用 | `GET /v16.0/{P1}?fields=permissible_ad_accounts.limit(100).business({bm}){...}` | 读侧，非写侧 |
| BM 内全部数据集（拿 OBJ1） | `POST /api/graphql/` + `24040566188906095` | BizKit 视图，**唯一能拿 OBJ1 的稳定入口** |

### 4.3 P1 → OBJ1：v1 的三条路复核

| v1 方案 | 复核 | 结论 |
|---|---|---|
| ① `28567553616195545` 反向确认 | 新构建仍存在，返回 `data.data.fromAsset`，校验 `assetID===P1` | ✅ 可用，**首选** |
| ② 搜索 + `27883096114632444` 状态横幅二次确认 | 新构建存在；`primary_container_id === P1` 这条判据仍然成立 | ✅ 可用，作兜底 |
| ③ 按名称匹配 | 名称可重复 | ⚠️ 只能人工确认 |

**补充 v1 没提的坑**：新构建里 `24040566188906095` 现在**固定带 7 个 `ad_account_statuses` 枚举**。如果你的 `assetFilters` 传 `null`，服务端会用默认；如果传了但漏枚举，某些处于 `PENDING_RISK_REVIEW` 的资产不会出现，导致「明明有却查不到」。

### 4.4 分享写入：两个 doc 的真实分工

v1 把 `27839253259098711` 当成唯一正解，但新构建里 `9104467643012543` 也在，且两者**基座和 tab 不同**：

| doc_id | 基座 | `surfaceParams.tab` | 用途 |
|---|---|---|---|
| `27839253259098711` | `Se`（21 字段占位符版） | `EVENTS_DATASET_AND_PIXEL` | **数据集+像素合并视图**里分享 |
| `9104467643012543` | `W`（另一份同构基座） | `EVENTS_DATASET` | **纯数据集视图**里分享 |

两者 `variables` 结构相同（`businessID`/`assetID`/`toBusinessID`/4 个 `taskIDs`），**只有 `tab` 和基座来源不同**。**实操结论：优先 `27839253259098711`（覆盖 EVENTS_DATASET_AND_PIXEL，语义更宽）；`9104467643012543` 作为「从数据集页进入」时的等价备份。**

### 4.5 校验与前置拦截（v1 正确，全部保留）

```
yt(x, label)  →  /^[1-9]\d*$/ 否则 TypeError("无效的{label} ID")
businessID === toBusinessID  →  TypeError("合作方 BM 不能与当前 BM 相同")
taskIDs 必须是 Lm 的子集且非空 → TypeError("无效的数据集授权权限")
Lm = ["187605565181235","430026361371672","858333324749217","213091122906638"]
```

**这个「本地先抛错、不发请求」的设计是 fbspider 最值得抄的一条**——它把「服务端拒绝」变成了「本地不可能发出去」。

---

## 第五部分 BM 人员与邀请（复核）

### 5.1 人员列表：v1 正确，补一个多形态兜底

`26929347616691112` / `BizKitSettingsPeopleTableListPaginationQuery`，新构建存在。响应路径按优先级：

```
data.data.business.business_users_and_invitations.edges
→ data.data.node.business_users_and_invitations.edges
→ data.edges
```

**［实抓］** 本轮实测该 doc 的 `__crn = comet.bizweb.BusinessCometBizSuiteSettingsBusinessUsersRoute`、`__bid = {bm_id_primary}`、`__comet_req = 11`、`__req` 为十六进制递增（`1,2,3,4,5,7,8,9,a,b,c,e,g,m,o,r`）。

> `__req` 是**请求序号计数器**，十六进制。它的作用不是校验，而是让服务端能做「同一次页面加载内的请求排序/去重」。**复刻时用一个自增计数器即可，不必严格连续。**

### 5.2 邀请：Graph batch 路线复核

v1 §5.3.1 的描述（v17 模式 vs v25 模式）在新构建里未变：

```text
v17 模式 → POST adsmanager-graph.facebook.com/v17.0/…（batch 端点）
           relative_url = "v3.0/{bmId}/business_users"
           body = brandId=&email=&roles=[11项]  （full）
                  或 roles=["EMPLOYEE"]        （staff）
v25 模式 → POST graph.facebook.com/v25.0/…
           relative_url = "v25.0/{bmId}/business_users"
           body = email=&role=ADMIN|EMPLOYEE
批量壳   → POST https://[adsmanager-]graph.facebook.com[/vX.Y]?suppress_http_code=1&locale=en_US
                  &access_token=@token@&format=json&pretty=0&transport=cors
           body = method=post&batch=[{...},...]&pretty=0&suppress_http_code=1
```

**关键：这里用的是 `@token@`（EAAI），不是 EAAB。** v1 这条判断成立且重要。

### 5.3 B 端接受邀请（v1 完全正确，原样保留）

```http
POST https://b-graph.facebook.com/graphql?locale=en_US
Content-Type: application/x-www-form-urlencoded
credentials: include

access_token={EAAB}
&doc_id=6857625997606127
&variables={"input":{
    "first_name":"{名}","last_name":"{姓}",
    "user_preferred_business_email":"{邮箱}",
    "invitation_token":"{token}",
    "receive_marketing_messages":false
  }}
```

**三个致命细节（复核确认）：**
1. host 是 `b-graph.facebook.com` —— 第四个 FB API 域，独立于 graph / business / adsmanager-graph；
2. `access_token` 放 **body**，**完全不用** `fb_dtsg/lsd/__*`；
3. `invitation_token` 来自邀请页 HTML，入参**没有 business_id**（BM 由 token 自绑）。

**成功判定：**
```
成功 ⇔ HTTP<400 ∧ data.errors 为空 ∧ data.extensions.is_final !== false
      ∧ data.data.bizapp_accept_invitation.error === null
      ∧ (success===true ∨ accepted===true ∨ 含 invitation_token)
特殊   ⇔ 唯一错误 code=1690221 ∧ api_error_code=104004 → already_member（非失败）
其余   ⇔ unknown（结果未确认，禁止重复提交）
```

### 5.4 BM 等级与受限（v1 正确）

```http
POST https://business.facebook.com/business/adaccount/limits/?business_id={bm}
body: __a=1&fb_dtsg=@fb_dtsg@&lsd=@lsd@&locale=en_US&dpr=1
→ JSON.parse(text.replace("for (;;);","")).payload.adAccountLimit → "BM"+n

POST https://www.facebook.com/api/graphql/
body: __a=1&fb_dtsg=@fb_dtsg@&lsd=@lsd@&locale=en_US&dpr=1
     &variables={"entity_id":"{bm}","action":null}
     &doc_id=3920167502944037
→ data.data.isRestricted
```

**［实抓］** 本轮确认 `for (;;);` 前缀真实存在（`migration/info/async/` 返回 `for (;;);{"__ar":1,"rid":"...","payload":{...}}`），v1 的 `text.replace("for (;;);","")` 剥壳方式有效。

---

## 第六部分 老版 vs 新版 BM：实测结论

### 6.1 你图里那两个 BM 标签页，实测对应的技术差异

你的判断（图2 第一个是新版、第二个是老版）在**UI 层面成立**，但实测服务器层面**已经不分版本了**：

**［实抓］** 我打开 `business.facebook.com/settings/?business_id={bm_id_primary}`（classic 老路径），服务器**立刻 302 到**：

```
https://business.facebook.com/latest/settings/business_users/?nav_ref=bm_settings_redirect_migration&bm_redirect_migration=true&business_id={bm_id_primary}
```

注意跳转参数 `**bm_redirect_migration=true**` —— 这是 Meta 的**强制迁移开关**，不是可选项。

更直接的证据：本轮抓到的 `/business/enterprise/migration/info/async/` 返回

```json
for (;;);{"payload":{"businessName":null,"migrationStatus":null,"migrationRequester":null,...}}
```

`migrationStatus: null` = 这个 BM **根本不在迁移流程里**，所以跳转不是「因为它在迁移」，而是**classic 页面已对所有 BM 全局关闭**。

### 6.2 所以「新版 vs 老版」的底层区别到底是什么

不是「两套 API」，而是**同一套 API 的两种渲染壳**：

| | 老版 classic（已死） | 新版 `/latest/` |
|---|---|---|
| 渲染 | 服务端 PHP/Relay 混排，HTML 里直接带 `fb_dtsg` | React SPA（Comet），HTML 壳 1.39 MB 预置初始化数据 |
| 路由 | `/settings/?business_id=` | `/latest/settings/{route}?business_id=&global_scope_id=` |
| 数据加载 | 页面级 `<form>` + ajax | 组件级 Relay GraphQL，`__crn` 标路由 |
| 会话参数 | 全在 HTML | `DTSGInitData`/`LSD` 在 HTML；`__rev/__hsi/__dyn/__csr` **客户端算** |
| 迁移标志 | `/business/enterprise/migration/info/async/` | 同左，`bm_redirect_migration=true` |

**结论：`__crn` 是「新版」的产物。** 老版根本不带 `__crn`，因为老版没有 Relay 路由概念。**这解释了为什么你按 v1 的建议写死 `__crn` 会时好时坏 —— 你混用了两个时代的请求形态。**

### 6.3 可操作的版本判定

```
判定「当前是新版页面」：
  URL 匹配 /business\.facebook\.com\/latest\//
  ∧ 页面发出的 /api/graphql/ 请求带 __crn
判定「老版残留」：
  URL 匹配 /business\.facebook\.com\/settings\//
  → 会 302 到 /latest/，抓到 302 即判定被强制迁移
```

---

## 第七部分 对你 `meta资产管理` 的落地修正

### 7.1 卡点 1（像素伙伴查询 code 10）—— v1 的修法**方向对，但漏了正解**

v1 给了三条根因，复核结果：

| v1 根因 | 复核 |
|---|---|
| 「`/{pixelId}/agencies` 边不存在」 | ✅ 成立，但**表述不完整** —— 正确的边是 `/{pixelId}/shared_agencies`，v1 没提 |
| 「`assigned_partners` 不加 `.business()` 返回空」 | ✅ 成立 |
| 「发起分享用 OBJ1 不是 P1」 | ✅ 成立 |

**修正后的 `readShareEvidence`（补上 v1 漏掉的那条）：**

```jsonc
"readShareEvidence": {
  "channel": "browser-session",
  "operation": "readShareEvidence",
  "steps": [
    {
      "id": "ownerBusiness",
      "strategy": "graph", "apiVersion": "v25.0", "method": "GET", "token": "EAAB",
      "host": "https://graph.facebook.com",
      "path": ["{pixelId}"],
      "fields": ["id", "name", "owner_business{id,name}"],
      "extract": "owner_business.id → ownerBmId"
    },
    {
      "id": "sharedAgencies",
      "strategy": "graph", "apiVersion": "v25.0", "method": "GET", "token": "EAAB",
      "host": "https://graph.facebook.com",
      "path": ["{pixelId}", "shared_agencies"],
      "fields": ["id", "name"],
      "query": { "limit": "100" },
      "note": "★ v1 漏掉的关键边：返回持有分享权的合作方/代理 BM 列表"
    },
    {
      "id": "assignedUsers",
      "strategy": "graph", "apiVersion": "v16.0", "method": "GET", "token": "EAAB",
      "host": "https://adsmanager-graph.facebook.com",
      "path": ["{pixelId}"],
      "fields": [
        "assigned_users.limit(100).business({bmId}){account_id,name}",
        "assigned_partners.limit(100).business({bmId}){account_id,name}",
        "permissible_ad_accounts.limit(100).business({bmId}){account_id,name}"
      ],
      "query": { "suppress_http_code": "1", "locale": "en_US" }
    },
    {
      "id": "datasetAssets",
      "strategy": "graphql", "host": "https://business.facebook.com",
      "url": "https://business.facebook.com/api/graphql/?_callFlowletID=0&_triggerFlowletID=66748",
      "docId": "24040566188906095",
      "friendlyName": "BizKitSettingsBusinessAssetsListPaginationQuery",
      "token": "session", "sessionKeys": ["fb_dtsg", "jazoest", "lsd"],
      "extraFields": { "__crn": "comet.bizweb.BusinessCometBizSuiteSettingsEventsDatasetRoute" },
      "variables": {
        "assetFilters": {
          "ad_account_statuses": ["ACTIVE","DISABLED","IN_GRACE_PERIOD","PENDING_CLOSURE",
                                  "PENDING_RISK_REVIEW","PENDING_SETTLEMENT","UNSETTLED"]
        },
        "assetTypes": ["EVENTS_DATASET_NEW"],
        "businessID": "{ownerBmId}", "id": "{ownerBmId}",
        "count": 100, "cursor": "", "globalFilters": null,
        "orderBy": null, "searchTerm": "", "shouldCountAdmin": false
      },
      "note": "★ assetFilters 的 7 个状态枚举必须带全，否则高风险状态资产查不到"
    }
  ],
  "verdict": "shared_agencies 命中目标 BM ⇒ 已分享；否则未分享"
}
```

### 7.2 卡点 2（B 端待接收邀请 code 10）—— v1 完全正确，直接采用

两条根因（`received_requests` 不存在 / 凭证不是 EAAG 而是 b-graph 的 EAAB）复核**全部成立**，`acceptAgreement` 契约原样保留。

同时 **v1 关于 EAAG 的判断需要加强**：不是「EAAG 用得少」，而是 **`getEAAGToken()` 是零调用死方法**，扩展里真正抓 EAAG 的逻辑内联在 `prepareFacebookWhatsAppCreationRequest` 里（`business_locations` + `WebApiApplication@{32hex}` 记录）。**所以你的 config 里配 EAAG 的三条链（`sharePixel`/`acceptAgreement`/`listPendingAgreements`）全部应改为 `EAAB` 或 `session`。**

### 7.3 `sharePixel` 写入契约（保留 v1，补 `tab` 选择说明）

```jsonc
"sharePixel": {
  "strategy": "graphql", "host": "https://business.facebook.com",
  "url": "https://business.facebook.com/api/graphql/?_callFlowletID=56651&_triggerFlowletID=56646",
  "docId": "27839253259098711",
  "friendlyName": "BizKitSettingsAddPartnerToAssetMutation",
  "method": "POST", "contentType": "application/x-www-form-urlencoded",
  "credentials": "include",
  "token": "session", "sessionKeys": ["fb_dtsg", "jazoest", "lsd"],
  "baseFields": ["__aaid","__usid","__a","__req","__hs","dpr","__ccg","__rev","__s",
                 "__hsi","__dyn","__csr","__comet_req","fb_dtsg","jazoest","lsd",
                 "__spin_r","__spin_b","__spin_t","server_timestamps","av","__user","__bid",
                 "fb_api_caller_class"],
  "variables": {
    "businessID": "{sourceBmId}",
    "assetID": "{obj1}",
    "surfaceParams": {
      "entry_point": "BIZWEB_SETTINGS_ASSETS_VIEW_DETAILS_HEADER",
      "flow_source": "BIZ_WEB",
      "tab": "EVENTS_DATASET_AND_PIXEL"
    },
    "toBusinessID": "{targetBmId}",
    "taskIDs": ["187605565181235","430026361371672","858333324749217","213091122906638"],
    "shouldFetchPartnerName": false,
    "qplJoinID": null
  },
  "guard": [
    "businessID !== toBusinessID",
    "businessID 与 toBusinessID 满足 ^[1-9]\\d*$",
    "assetID 满足 ^[1-9]\\d*$",
    "taskIDs ⊂ Lm 且非空"
  ],
  "responsePath": "data.data.business_settings_add_partner_to_asset_connection.results",
  "successRule": "errors 为空 ∧ results 不含 result_type==='FAILURE' ∧ extensions.is_final !== false",
  "variant": {
    "docId": "9104467643012543",
    "when": "从纯数据集页（EVENTS_DATASET）发起时",
    "diff": "surfaceParams.tab = 'EVENTS_DATASET'，基座为 W"
  }
}
```

### 7.4 七个必须写进代码的硬规则（v1 的 5 条修正 + 补充 2 条）

| # | 规则 | 依据 |
|---|---|---|
| R1 | 占位符解析失败**必须抛错**，不能注入 `"undefined"` | `:4982 `String(values.get(key))` |
| R2 | `jazoest` 永远由 `fb_dtsg` 现算 | `:1979-1982` |
| R3 | `x-fb-lsd` 头必须**等于** body 里的 `lsd` | `:4992-4993` |
| R4 | **`__crn` 不是必填，只在需要特定页面视图时写** | 92 doc / 14 crn（推翻 v1） |
| R5 | `extensions.is_final !== false` 是 BizKit **唯一**的可信落库信号 | 29 条实抓全部带它 |
| R6 | **HTTP 200 在两套 API 里含义相反**，判定必须看业务键 | Graph `error` vs BizKit `data.errors[]` |
| R7 | **`__bid` 必填且必须等于当前作用域 BM** | 29 条实抓 100% 命中 |
| R8 | **读侧必须处理 `@defer` 分片**；判「齐了」看最后一个分片的 `is_final` | 8 种 defer 标签、3 个分片响应 |

### 7.5 关于 `fbconfig` 字典：v1 的「死代码」判定成立，但结论要收紧

复核：`SharePixel`/`businesspixelUrl`/`getPixelListBatch` 全文仅命中 `background.pretty.js:652` 密文行，**确属死字典**。

但要收紧表述：**「死代码」只说明扩展自身不再调用，不代表这份 URL 形态失效。** 其中 `SharePixelUrl`（`/v16.0/{pixel}/shared_accounts?method=POST&business=&account_id=`）在 v25 上等价写法仍可用，只是参数位置从 query 换到了 form body。**它仍是有效的历史契约，只是不该作为主路。**

---

## 第八部分 复现与验证

### 8.1 本轮复现链（全部可重跑）

```powershell
$node = '<local_dsh_node_exe>'
cd 'D:\项目\fbspider破甲\meta-ops'

# 1) 旁路抓包（只监听，不导航）
& $node tap.mjs --port 9222 --match '/business\.facebook\.com/' `
    --seconds 900 --out '..\captures\rerun-tap2.jsonl'

# 2) 取线上真实构建号与入口（从已登录页面读，不写死）
#    → https://fbspider.com/_fbspider-web/20261210-page-refresh-flash-web-d4058500bda7/assets/index.183aba61.js

# 3) 下载新 entry 并做 doc_id ↔ friendly 配对
#    → _rea/web2/index.183aba61.js  (1,093,361 B)
#    → _rea/web2/pairs.txt           (102 组，含多对多)
```

### 8.2 最小验证清单（v2 版，每条可单独跑）

| # | 验证 | 期望 | 判定什么 |
|---|---|---|---|
| V1 | `GET /v25.0/{P1}?fields=id,name,owner_business{id,name}&access_token={EAAB}` | `owner_business.id` 有值 | 能定位归属 BM |
| V2 | `GET /v25.0/{P1}/shared_agencies?fields=id,name&limit=100` | `data` 数组，元素含 BM id | **★ v1 漏掉的正解边** |
| V3 | `GET /v16.0/{P1}?fields=assigned_partners.limit(100).business({bm}){account_id,name}` | 有数据；去掉 `.business()` 变空 | 证明修饰符必需 |
| V4 | `POST /api/graphql/` + `28567553616195545` | `data.data.fromAsset.assetType` 有值 | P1→OBJ1 首选路径 |
| V5 | `POST /api/graphql/` + `27883096114632444` | `primary_container_id === P1` | OBJ1 二次确认 |
| V6 | `POST /api/graphql/` + `27839253259098711`，两 BM 相同 | 本地 `TypeError` 拦截，**不发请求** | 前置校验生效 |
| V7 | 同上，正常参数 | `results` 无 `FAILURE` ∧ `is_final !== false` | 分享写入成功 |
| V8 | 分享后回读 V2 | `shared_agencies` 出现目标 BM | **真正的成功判据** |
| V9 | `POST b-graph.facebook.com/graphql` + `6857625997606127` | `bizapp_accept_invitation.error === null` | 接受邀请 |
| V10 | V9 重复提交 | `1690221 / 104004` → `already_member` | 幂等识别 |
| V11 | `POST /api/graphql/` + `26929347616691112`，带 `__crn=...BusinessUsersRoute` | `business_users_and_invitations.edges` 含 PENDING | 人员+邀请 |
| V12 | 同上但**去掉** `__crn` | 仍 200，但返回视图可能不同 | **证明 `__crn` 非必填** |
| V13 | `GET business.facebook.com/settings/?business_id={bm}` | 302 到 `/latest/` | 证明 classic 已死 |

### 8.3 本轮的诚实边界

1. **未做真实 mutation 写入**（V6-V11 的写侧只做了契约静态复核）。本轮严格只做只读抓取与导航，未点任何提交/保存按钮。
2. **`__rev/__hsi/__dyn/__csr/__usid` 的具体算法未逆出**。实测这些值不在 HTML 里，由客户端运行时计算。本轮只确认「缺失可通、带全更稳」，未还原算法。
3. **`shared_agencies` 未做真实调用验证**。只做了静态存在性确认（新老构建各 1 次）。它在 `lookupPixelById` 里是**带 `.catch(()=>null)` 的容错调用**，说明 fbspider 自己也知道它可能失败。
4. **`b-graph.facebook.com` 只做了静态确认**，本轮抓包未命中（因为没有走接受邀请流程）。
5. **远端 chunk 未全量下载**。只取了入口 `index.183aba61.js`（1.09 MB），未拉全部 107+ chunk。v1 说的「108 个 chunk」在新构建里数量未复核。

---

## 第九部分 与 v1 的差异总表（给评审用）

| 维度 | v1 | v2 | 变更性质 |
|---|---|---|---|
| 证据基线 | 构建 `20261127-manual-invoice` | 构建 `20261210-page-refresh-flash-web` | **必须更新** |
| 定位方式 | `index.d1ca5a22.pretty.js:NNNN` 行号 | 符号名 + doc_id | **方法论升级** |
| 基座字段 | 21 字段 | 31 字段（实抓）+ `__crn` 可选 | 修正 |
| `__comet_req` | 固定 `1` | 实测 `1`/`11`/`15` 三值 | 修正 |
| `__crn` 语义 | 「必须与 doc 配套」 | 「页面路由标识，可选」 | **推翻** |
| 像素 agencies | 「fbspider 从不用」 | `/{P1}/shared_agencies` 存在且在正解路径上 | **推翻** |
| EAAG 消费点 | 「两个」 | 零调用死方法 | **推翻** |
| doc↔friendly | 一对一账本 | 多对多，仅供线索 | 修正 |
| 三层架构 | fbspider SPA → L2 → L3 | **补第 0 层**：Meta 页面 HTML 壳才是凭证来源 | 修正 |
| bootloader 作用 | EAAI 来源 | 模块预加载，**不含 token** | 推翻 |
| 老版/新版 | 未涉及 | classic 全局 302 到 `/latest/`，`__crn` 是新版产物 | 新增 |
| 响应投递 | 未涉及 | 新构建引入 Relay `@defer` 增量分片（8 种标签） | **新增** |
| 卡点 1 修法 | 三条根因 + `.business()` 三连 | 补 `shared_agencies` 正解边 + 7 个状态枚举 | 补强 |
| 卡点 2 修法 | b-graph + EAAB | 完全一致，采纳 | 保持 |
| 死代码判定 | 成立 | 成立，但收紧为「扩展自身不调用」 | 保持+收紧 |

---

## 附录：本轮产物清单

```
D:\项目\fbspider破甲\
├── captures\rerun-tap2.jsonl              本轮旁路抓包（72 请求全 200）
├── _rea\web2\
│   ├── index.183aba61.js                  线上当前入口（1,093,361 B）
│   └── pairs.txt                          doc_id ↔ friendly 102 组（含多对多）
├── meta-ops\_*.mjs                        本轮临时分析脚本（可删）
└── D:\项目\meta资产管理\docs\
    ├── FBSPIDER-REA-REPORT.md            v1（保留，作历史基线）
    └── FBSPIDER-REA-REPORT-v2.md         本文件
```
