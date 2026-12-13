# Wave 7 前置实机只读诊断与最小抓包报告

> **采集模式**：100% 只读 · 零写操作 · 100% 脱敏  
> **测试窗口**：独立 Chrome CDP（`http://127.0.0.1:9222`），扩展工作台 `live` 模式（`Browser Session` 通道，登录态 `c_user` / `xs` 有效，`i_user` 未设置）

---

## 一、总览结论表

| Probe | 实机现象 | 根因定论（已实测证实） | 代码定位 |
|---|---|---|---|
| **Probe 1**（对应问题 ⑤ ⑧） | 像素管理「分配像素」对 `client_pixels`（`AGENCY` 共享像素）全部显示「权限待核验」并被阻断 | `BizKitSettingsBusinessAssetsListPaginationQuery`（`28742733598710547`）对 `OWNER` 与 `AGENCY` 边均**不返回 `owning_business` 字段**（`CONFIRMED_ABSENT_IN_CAPTURE`）；`readReceiverPermissions` 的 `isAgencyGranted` 强制要求 `numericId(matched.owningBusiness.id)` 导致所有 `AGENCY` 共享像素一律被拒；同时 `owned_pixels` 不返回 `permitted_tasks`，仅 `client_pixels` 返回 `owner_business` 与 `permitted_tasks` | [meta-session-transport.mjs:1826](../../extension/meta-session-transport.mjs#L1826)、[meta-session-transport.mjs:2051-2057](../../extension/meta-session-transport.mjs#L2051-L2057)、[pixel-workbench.mjs:153-166](../../extension/features/pixel-workbench.mjs#L153-L166) |
| **Probe 2**（对应问题 ⑦） | BM 邀请「写前防重预检」报未能解析服务端预载数据 | `GET /latest/settings/business_users?business_id={bm_id}` 被服务端 `302` 重定向至 `/security/twofactor/reauth/?...&reauth_support_business_id={bm_id}`（`200 OK`，`0` 个 `data-sjs` 载荷，`business_users_and_invitations` 缺失），且 `detectAuthPageIssue` 未识别该路径；另直接调用 `BizKitSettingsPeopleTableListPaginationQuery`（`28178642815148308`）时，现有代码传 `orderBy: ""` 触发 `code: 1675012`（`noncoercible_variable_value`），改为 `orderBy: null` + `cursor: null` 即可**直接返回第 1 页** | [bm-session-transport.mjs:1143-1166](../../extension/transports/bm-session-transport.mjs#L1143-L1166)、[bm-session-transport.mjs:1214-1228](../../extension/transports/bm-session-transport.mjs#L1214-L1228) |
| **Probe 3**（对应问题 ⑥） | 主页批量授权点击「预览授权清单」表面无反应 | **双重根因**：① 网络层 `resolvePageTargetUser`（`useProfilePlusAddPermissionsSearchDataSourceQuery`，`9673725249401044`）在无 `i_user` Cookie 的个人主账号上下文下传了 `av = {page_profile_id}`、`__user = {page_profile_id}`，返回 `HTTP 200` / `data: null`；对比实测传 `av = {uid}`、`__user = {uid}` 无需切 `i_user` 即可直接成功返回 `profile_plus_user_search`。② UI 层 `runBulkReview()` 写入失败提示到 `alertEl.textContent` 后紧接调用 `syncBulkInputs()`，其 `else` 分支立即将 `alertEl.textContent` 清空为 `""` | [page-session-transport.mjs:971-977](../../extension/transports/page-session-transport.mjs#L971-L977)、[page-session-transport.mjs:643-644](../../extension/transports/page-session-transport.mjs#L643-L644)、[page-management.mjs:207](../../extension/features/page-management.mjs#L207)、[page-management.mjs:303-306](../../extension/features/page-management.mjs#L303-L306) |
| **Probe 4**（对应问题 ③） | 主页「投放资格」当前全部显示未知 | ① `GET /v18.0/me/accounts` 原生支持 `promotion_eligible`、`promotion_ineligible_reason`（实测 `"BOOSTED_POST__INTEGRITY_ADS_PRODUCTS_FEATURE_LIMIT"`）、`can_post`、`is_permanently_closed`、`is_owned`、`has_transitioned_to_new_page_experience`、`ads_eligibility`（仅返回 `live_shopping` 子项）；`advertising_restriction_status` 静默忽略（`CONFIRMED_ABSENT_IN_CAPTURE`）。② 业务支持中心实际使用的 GraphQL 为 `AccountQualityBusinessAdvertisingIssuesQuery`（`27708385888845923`）与 `AccountQualityUserAdvertisingIssuesQuery`（`25277872628510453`），读取 `owned_pages.nodes[]` / `client_pages.nodes[]` / `admined_pages.nodes[]` 下的 `advertising_restriction_info.{is_restricted, status, restriction_date, restriction_type}` | [page-session-transport.mjs:193](../../extension/transports/page-session-transport.mjs#L193)、[page-session-transport.mjs:709-712](../../extension/transports/page-session-transport.mjs#L709-L712) |

---

## 二、Probe 1：像素管理「分配像素」阻断原因与 `owned_pixels` / `client_pixels` 实测

### 1.1 UI 状态与阻断表现（单 BM 过滤实测）

对 1 个同时拥有自有像素（2 颗）与共享像素（5 颗）的授权测试 BM 执行单 BM「更新」后：

| 行范围 | 像素来源 | `verificationStatus` | `verificationLabel` | `verificationReason`（DOM `title`） | 勾选后点击「分配像素」 |
|---|---|---|---|---|---|
| 0–1（2 颗） | `owned_pixels`（`OWNER`） | `granted` | `已具备权限` | `已具备权限` | 允许 |
| 2–6（5 颗） | `client_pixels`（`AGENCY`） | `unverified` | `权限待核验` | `权限待核验 · 当前接收方 BM 对该像素尚未确认具备投放权限` | 被 `validateAssignSelection` 拦截（`INELIGIBLE_PIXELS`） |

仪表盘脱敏诊断摘要记录：`listPixels` 2 次 `done`（分别返回 `2` 与 `5` 条），`listPendingAgreements` 1 次 `done`（`itemCount: 0`），`readReceiverPermissions` 前 2 次 `done`（`OWNER` 像素），后 5 次均以 `stage: "operation-failed"`, `errorCode: "READ_FAILED"` 结束。

### 1.2 `GET /{bm_id}/owned_pixels` vs `client_pixels` 真实返回结构

请求参数：`fields=id,name,owner_business,permitted_tasks&limit=100`

1. **`GET /v16.0/{bm_id}/owned_pixels`（HTTP `200`，`itemCount: 2`）**
   - 顶层返回键：`["data", "paging", "__fb_trace_id__", "__www_request_id__"]`
   - `data[]` 元素顶层键：**仅 `["id", "name", "owner_business"]`**
   - **`permitted_tasks`**：`CONFIRMED_ABSENT_IN_CAPTURE`（自有像素边不返回该字段）
   - 元素脱敏结构：
     ```json
     {
       "id": "{pixel_id_1}",
       "name": "{pixel_name}",
       "owner_business": {
         "id": "{bm_id}",
         "name": "{bm_name}"
       }
     }
     ```

2. **`GET /v16.0/{bm_id}/client_pixels`（HTTP `200`，`itemCount: 5`）**
   - 顶层返回键：`["data", "paging", "__fb_trace_id__", "__www_request_id__"]`
   - `data[]` 元素顶层键：`["id", "name", "owner_business", "permitted_tasks"]`
   - 元素脱敏结构：
     ```json
     {
       "id": "{pixel_id_3}",
       "name": "{pixel_name}",
       "owner_business": {
         "id": "{other_bm_1}",
         "name": "{bm_name}"
       },
       "permitted_tasks": ["ADVERTISE", "UPLOAD", "ANALYZE", "EDIT"]
     }
     ```

### 1.3 `readReceiverPermissions` GraphQL 载荷与不匹配字段定位

1. **`BizKitSettingsBusinessAssetsListPaginationQuery`（`doc_id: 28742733598710547`，HTTP `200`）**
   - 请求 `variables`（递归展开）：
     ```json
     {
       "assetFilters": {},
       "assetTypes": ["EVENTS_DATASET_NEW", "PIXEL"],
       "businessID": "{bm_id}",
       "count": 100,
       "cursor": null,
       "globalFilters": {},
       "includeDiscoveryAssets": false,
       "orderBy": null,
       "searchTerm": "",
       "id": "{bm_id}"
     }
     ```
   - 响应 `data.node.id === "{bm_id}"`（`true`），`connected_objects.page_info.has_next_page === false`，`edges.length === 7`（2 条 `OWNER`，5 条 `AGENCY`）。
   - `AGENCY` 边脱敏骨架：
     ```json
     {
       "node": {
         "__typename": "OffsiteSignalContainerBusinessObject",
         "__isBusinessObjectRenderedInUI": "string(len=36)",
         "business_object_relationship_to_business": "AGENCY",
         "assetID": "{obj_id_3}",
         "assetType": "EVENTS_DATASET_NEW",
         "business_object_id": "{obj_id_3}",
         "business_asset_type": "EVENTS_DATASET_NEW",
         "__isNode": "string(len=36)",
         "id": "{obj_id_3}"
       },
       "renderBusinessObject": {
         "__typename": "OffsiteSignalContainerBusinessObject",
         "dataset_integrations": { "integration_types": [] },
         "business_object_picture": null,
         "business_asset_type": "EVENTS_DATASET_NEW",
         "business_object_name": "{pixel_name}",
         "__isBusinessConnectedObjectWithPermittedUsers": "string(len=36)",
         "business_object_id": "{obj_id_3}",
         "viewer_permission_request_status": "GRANTED",
         "__isBusinessObjectRenderedInUI": "string(len=36)",
         "relationshipToBusiness": "AGENCY",
         "__isNode": "string(len=36)",
         "id": "{obj_id_3}"
       }
     }
     ```

2. **`BizKitSettingsAssetStatusBannerQuery`（`doc_id: 27883096114632444`，HTTP `200`）**
   - 请求 `variables`：`{ "assetID": "{obj_id_3}", "businessID": "{bm_id}" }`
   - 响应 `data.business_object_rendered_in_ui`：
     - `__typename`: `"OffsiteSignalContainerBusinessObject"`
     - `id`: `"{obj_id_3}"`（`business_object_id` 在此返回体中为 `CONFIRMED_ABSENT_IN_CAPTURE`）
     - `primary_container_id`: `"{pixel_id_*}"`（与 `client_pixels` 像素编号一一互证通过）

3. **导致判定失败的精确字段位置（对照 `extension/meta-session-transport.mjs:1791-2065`）**：
   - `assetType`（`EVENTS_DATASET_NEW`）、`__typename`（`OffsiteSignalContainerBusinessObject`）、`business_object_id`（`{obj_id_*}`）、`primary_container_id`（`{pixel_id_*}`）、`relationshipToBusiness`（`AGENCY`）、`viewer_permission_request_status`（`GRANTED`）**全部通过校验**。
   - `business_object_ui_id` 在列表中为 `CONFIRMED_ABSENT_IN_CAPTURE`（`row.uiId === null`），导致代码不得不逐个对象调用 `verifyDatasetBanner`（每颗像素最多触发 7 次横幅查询）。
   - **致命卡点在 `owning_business`**：`node.owning_business` 与 `renderBusinessObject.owning_business` 均 **`CONFIRMED_ABSENT_IN_CAPTURE`**，使 `matched.owningBusiness.id === null`（`hasRawId === false`）。
     - 对 `OWNER` 像素，第 2050 行允许 `!matched.owningBusiness.hasRawId`，因此放行；
     - 对 `AGENCY` 像素，第 2053 行强制要求 `numericId(matched.owningBusiness.id)` 为真，**恒为 `false`**，直接命中第 2056 行返回 `READ_FAILED`。

---

## 三、Probe 2：BM 邀请写前防重预检报错与 GraphQL 首页直出验证

### 3.1 `GET /latest/settings/business_users?business_id={bm_id}` 实测链

在「BM 管理」选中 1 个授权测试 BM →「增加授权」→ 输入占位邮箱 `probe-readonly-check@example.invalid` → 点击「写前防重预检」：

- **UI 提示**：`BM {bm_id} 写前防重预检失败：读取 BM 人员与邀请列表失败 · 未能解析服务端预载数据`
- **网络重定向链**：
  1. `GET https://business.facebook.com/latest/settings/business_users?business_id={bm_id}` → **HTTP `302`**
  2. `Location`: `https://business.facebook.com/security/twofactor/reauth/?twofac_next={val}&type=avoid_bypass&app_id=0&save_device=0&reauth_support_business_id={bm_id}`
  3. 最终落地：**HTTP `200`**，`Content-Type: text/html; charset="utf-8"`，响应体长度 `177,872` 字节，`<title>Meta Business Suite</title>`。
- **HTML 内容核验**：
  - `<script type="application/json" data-sjs>` 数量：**`0`**
  - `business_users_and_invitations` 命中：**`false`**
  - `BizKitSettingsPeopleTableListPaginationQuery` 命中：**`false`**
  - `hasLoginForm`: `false`、`hasCheckpoint`: `false`
- **失败根因**：Meta 对部分 BM 的 `/latest/settings/business_users` 页面强制 `302` 跳转到 `/security/twofactor/reauth/` 二次验证壳页；`detectAuthPageIssue`（[bm-session-transport.mjs:1143](../../extension/transports/bm-session-transport.mjs#L1143)）未识别 `/security/twofactor/reauth/` 路径，导致代码落入 `extractBmPeoplePreload(text)` 并抛出「未能解析服务端预载数据」。

### 3.2 `BizKitSettingsPeopleTableListPaginationQuery`（`doc_id: 28178642815148308`）首页直出探针

1. **按现网代码现有 `variables`（`orderBy: ""`, `cursor: null`, `first: 20`）**：
   - 返回 HTTP `200`，但**报错失败**：
     - `errors[0].code`: **`1675012`**
     - `errors[0].severity`: `"CRITICAL"`
     - `errors[0].message`: `"A server error noncoercible_variable_value occured. Check server logs for details."`
     - `data.node.business_users_and_invitations`: 缺失（`null`）
   - 原因：`orderBy` 为 GraphQL 枚举/可空字段，传空字符串 `""` 触发变量类型强转失败（`noncoercible_variable_value`）。

2. **将 `orderBy` 改为 `null` 后再次单次只读探测（`cursor: null`, `first: 20`, `orderBy: null`）**：
   - **直接成功返回第 1 页！**（HTTP `200`，`errors: []`，`data.node.id === "{bm_id}"`）
   - 请求 `variables`（递归展开）：
     ```json
     {
       "id": "{bm_id}",
       "first": 20,
       "cursor": null,
       "searchTerm": "",
       "orderBy": null,
       "asset_types": null,
       "businessAccessType": null,
       "businessAccountTypes": null,
       "businessUserStatusType": null,
       "permissions": null,
       "isUnifiedSettings": true,
       "shouldUseNewEmptyState": false,
       "__relay_internal__pv__BizKitSettingsPeopleEmptyStaterelayprovider": false
     }
     ```
   - 响应结果：`edges` 数量 `5`，节点 `__typename` 为 `["BusinessUser"]`，`page_info` 为 `{ "has_next_page": false, "end_cursor": "string(len=90)" }`。
   - 节点骨架与 SSR 预载结构完全一致（包含 `node.{__typename, id}`、`userInfoForSelection.{id, name, email, permitted_business_account_tasks[{task_id}]}`、`nameColumn.{id, name, email, pending_email, firstName, lastName, is_two_fac_blocked, backed_user_type}`、`roleColumn.permitted_business_account_tasks_summary`、`statusColumn.{email, pending_email, ...}`、`lastActiveColumn`、`actionsColumn.{businessUserID, email, pendingEmail, ...}`、`bulkUpdatePermissionsData.permitted_business_account_tasks`）。

---

## 四、Probe 3：主页批量授权「预览授权清单」无反应根因

### 4.1 现场请求与 UI 观测

在「主页管理」勾选 1 颗测试主页 → 打开「授权」抽屉 → 输入 `https://www.facebook.com/profile.php?id={target_uid}` + 测试占位密码 → 点击「预览授权清单」：

- **Cookie 状态**：`c_user` / `xs` 存在，**`i_user` 为 `ABSENT`**（个人主账号上下文）。
- **捕获请求**：`useProfilePlusAddPermissionsSearchDataSourceQuery`（`doc_id: 9673725249401044`）
  - `av`: **`{page_profile_id}`**
  - `__user`: **`{page_profile_id}`**
  - `variables`: `{ "search_term": "{target_uid}" }`（前端 `parsePageAuthTargets` 已成功将 `profile.php?id=...` 规范化提取为纯数字 `{target_uid}`）
- **实际响应**：HTTP **`200`**，`errors: null`，**`data: null`**（`profile_plus_user_search` 缺失）。
- **UI DOM 观测**：按钮恢复可点击，但 `#page-auth-status` 的 `textContent` 为 **`""`（空字符串）**，且未跳转到预览清单步骤，呈现「点击完全无反应」。

### 4.2 对比只读探针结论（不切 `i_user` 能否成功？）

在相同个人主账号上下文（`i_user = ABSENT`）下执行对比只读请求：

| 对比组 | `av` | `__user` | `i_user` Cookie | `variables.search_term` | HTTP 状态 | `errors` | 响应 `data` |
|---|---|---|---|---|---|---|---|
| 现网代码（Part A） | `{page_profile_id}` | `{page_profile_id}` | `ABSENT` | `"{target_uid}"` | `200` | `null` | **`null`**（失败） |
| 个人主号对比（Part B） | `{uid}` | `{uid}` | `ABSENT` | `"{target_uid}"` | `200` | `null` | **`profile_plus_user_search: [{ user_id: "{target_uid}", name: "{person_name}", profile_pic_url: "url(...)", description: null }]`**（**直接成功**） |

**确定结论**：
1. **不需要切换 `i_user`**：`useProfilePlusAddPermissionsSearchDataSourceQuery`（`9673725249401044`）在个人主账号 Cookie 下，只要请求体 `av` 与 `__user` 与当前登录 `c_user`（`{uid}`）一致即可成功返回结果；当前代码（[page-session-transport.mjs:976](../../extension/transports/page-session-transport.mjs#L976) 与 [643-644](../../extension/transports/page-session-transport.mjs#L643-L644)）在未切换 `i_user` 时将 `av` 与 `__user` 强设为 `{page_profile_id}`，导致 Meta 拒绝返回 `data`（返回 `null`）。
2. **UI 吞错导致「无反应」**：`runBulkReview()`（[page-management.mjs:303-306](../../extension/features/page-management.mjs#L303-L306)）在 `plan.ok === false` 时先写入 `alertEl.textContent = plan.message`，紧接着调用 `syncBulkInputs()`，而 `syncBulkInputs()` 的 `else` 分支（[page-management.mjs:207](../../extension/features/page-management.mjs#L207)）无条件执行 `alertEl.textContent = ''`，在同一微任务内把错误文案清空。

---

## 五、Probe 4：公共主页「投放资格」真实数据源

### 5.1 轻量 Graph API 字段探针（`POST /v18.0/me/accounts`，`method=get`，`limit=3`）

实测 HTTP **`200`**，`error: null`，返回字段与值类型如下：

| 字段名 | 是否返回 | 实测值类型 / 示例值 | 说明 |
|---|---|---|---|
| `promotion_eligible` | 是 | `boolean(false)` | 是否具备推广/投放资格 |
| `promotion_ineligible_reason` | 是 | `string`：`"BOOSTED_POST__INTEGRITY_ADS_PRODUCTS_FEATURE_LIMIT"` | 不可推广原因常量 |
| `can_post` | 是 | `boolean(false)` | 是否允许发帖 |
| `is_permanently_closed` | 是 | `boolean(false)` | 是否永久关闭 |
| `is_owned` | 是 | `boolean(true)` | 是否自有 |
| `has_transitioned_to_new_page_experience` | 是 | `boolean(true)` | 是否已迁移新版主页体验 |
| `ads_eligibility` | 是 | `{ "data": [{ "live_shopping": { "live_video_ads": true, "instagram_live_video_ads": false } }] }` | **注意**：仅包含 `live_shopping` 子字段，并非主页整体广告受限状态 |
| `advertising_restriction_status` | **否** | `CONFIRMED_ABSENT_IN_CAPTURE` | 请求未报 `100` 错误但响应中未返回该字段 |

### 5.2 Meta 业务支持中心（`business-support-home`）只读抓包结果

导航路径：`https://business.facebook.com/business-support-home/` → 只读点击「查看我的账户」（`/business-support-home/?landing_page=overview&source=link`）。

捕获到的核心业务支持中心 GraphQL 契约（全部为 `POST https://business.facebook.com/api/graphql/`，HTTP `200`）：

1. **`AccountQualityUserAdvertisingIssuesQuery`**（`doc_id: 25277872628510453`）— **个人名下主页投放受限查询**
   - `variables`（递归）：`{ "startTime": number }`（Unix 秒级时间戳）
   - 响应核心结构：
     ```json
     {
       "data": {
         "assetOwnerData": {
           "ad_accounts": { "nodes": [{ "rejected_ad_count": 0, "advertising_restriction_info": { "is_restricted": false, "status": "NOT_RESTRICTED", "restriction_date": null, "restriction_type": null }, "id": "{numeric_id}" }] },
           "admined_pages": { "nodes": [] }
         }
       }
     }
     ```

2. **`AccountQualityBusinessAdvertisingIssuesQuery`**（`doc_id: 27708385888845923`）— **BM 名下主页投放受限查询（核心数据源）**
   - `variables`（递归）：`{ "assetOwnerId": "{bm_id}", "startTime": number }`
   - 响应核心结构（实测在 3 个 BM 下分别命中 `owned_pages.nodes` 4 条、2 条与 `client_pages.nodes` 1 条）：
     ```json
     {
       "data": {
         "assetOwnerData": {
           "__typename": "AdBusiness",
           "id": "{bm_id}",
           "owned_pages": {
             "nodes": [
               {
                 "id": "{numeric_id}",
                 "advertising_restriction_info": {
                   "is_restricted": false,
                   "status": "NOT_RESTRICTED",
                   "restriction_date": null,
                   "restriction_type": null
                 }
               }
             ]
           },
           "client_pages": {
             "nodes": [
               {
                 "id": "{numeric_id}",
                 "advertising_restriction_info": {
                   "is_restricted": false,
                   "status": "NOT_RESTRICTED",
                   "restriction_date": null,
                   "restriction_type": null
                 }
               }
             ]
           }
         }
       }
     }
     ```
   - **ID 字段说明**：返回节点字段为 `id`（`owned_pages` / `client_pages` 节点仅返回 `id` 与 `advertising_restriction_info`；本轮 `me/accounts?limit=5` 样本未与该 `id` 重叠，结合 GraphQL `Page` 节点语义推断为内部 `pageInternalId`，后续接入前可对单页互证确认；另有 1 组 `owned_pages` 节点的 `advertising_restriction_info` 为 `null`）。

3. **`useAccountQualityHubIssueQueryWrapperQuery`**（`doc_id: 29353826024213272`）— **单资产受限详情查询（补充枚举）**
   - `variables`（递归）：`{ "caller": "BUSINESS_SUPPORT_HOME_ACCOUNT_OVERVIEW", "id": "{numeric_id}", "startTime": number }`
   - 在受限 `AdBusiness` / `AdAccount` 节点上观测到完整的 `advertising_restriction_info` 枚举值：
     - `is_restricted`: `true` | `false`
     - `status`: `"NOT_RESTRICTED"` | `"VANILLA_RESTRICTED"` | `"APPEAL_TIMEOUT"`
     - `restriction_type`: `null` | `"ALE"`
     - `additional_parameters.appeal_ineligibility_reason`: `"ELIGIBLE"`

4. **其他概览辅助查询**：`AccountQualityHubOverviewQuery`（`24978143705145562`，`variables: {}`）、`AccountQualityHubAccountOverviewQuery`（`39974727015459365`）、`AccountQualityHubLandingPageOutstandingAccountsListQuery`（`24799878136361947`）、`AccountQualityHubLandingPageOutstandingAssetsListQuery`（`24968896582804368`）。

---

## 六、抓包纪律与门禁复核确认

- **100% 只读执行**：全程零写操作、零触发确认提交、零修改任何 BM/主页/像素/成员/邀请状态。
- **零原始产物残留**：未向仓库写入任何 `.har` 或原始 CDP 网络转储；临时目录 `%TEMP%\ag-wave7-diag\` 已永久删除。
- **零脱敏泄漏**：全文不包含真实数字 ID（仅保留 `doc_id`、HTTP/Meta 错误码与小整数计数）、真实姓名/邮箱/BM/主页/像素名称、Cookie、Token、`fb_dtsg`、`lsd` 或密码信封密文。
- **静态门禁**：已执行 `node scripts/check.mjs --static-only`，退出码 `0`（`findings: 0`）。
