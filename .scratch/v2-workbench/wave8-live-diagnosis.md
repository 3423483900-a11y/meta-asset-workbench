# Wave 8 受控实机故障诊断与原生对比抓包报告

> 采集时间：2026-12-03（`127.0.0.1:9222` 窗口 A 与 `127.0.0.1:9223` 窗口 B）  
> 脱敏声明：全文已剔除所有真实数字 ID（保留 GraphQL `doc_id`、HTTP/Meta 错误码、密钥版本与小规模枚举/计数）、真实邮箱、真实姓名、真实 BM/主页名称、Cookie、Token、`fb_dtsg`、`lsd`、密码明文及密码信封前缀字面量。

---

## 一、5 项 Probe 总览定论表

| Probe | 故障现象 | 实机根因 | 代码定位 | 原生对照 Diff 结论 | 建议修复方向 |
| --- | --- | --- | --- | --- | --- |
| **Probe A** | 主页批量授权提示「未能从平台页面解析有效的密码加密公钥」 | Meta `www.facebook.com/login/` 已由旧版驼峰 `pubKey` / `PasswordEncryptionKeyStore` 迁移为 CAA 蛇形键结构 `caa_password_encryption_data.encryption_data` / `password_encryption.encryption_data`（`key_id` + `public_key`），原 4 条正则全部失配 | `extension/transports/password-envelope.mjs:430-448`（`extractPasswordPublicKey`） | 登录页 `GET /login/`（`credentials: 'omit'`）仍为 200 且直接携带 CAA 公钥；`/settings/?tab=profile_access` 无密码公钥（仅含 `BLOKS_PAYLOAD_SIGNING` 公钥） | 在 `extractPasswordPublicKey` 优先匹配 `"caa_password_encryption_data":{"encryption_data":{"key_id":<int>,"public_key":"<64-hex>"}}` 与 `"password_encryption":{"encryption_data":{...}}`，**避开**同页 `InstagramPasswordEncryption`（`key_id` 为字符串 `"10"`） |
| **Probe B** | BM 增加授权返回「平台拒绝了该项操作 (`inviteBmMember · response · HTTP 200`)」 | Meta 服务端对目标 BM/邀请直接返回 `code: 4832002`（`api_error_code: 100`，`summary: "用户无法加入业务账户"`，`description_raw: "无法把这位用户加入业务账户。"`）；扩展未透传具体错误摘要而折叠为泛化提示 | `extension/transports/bm-session-transport.mjs:2008-2117`、`extension/transports/session-base.mjs`（错误映射） | 扩展与 Meta 原生发出的 `BizKitSettingsInvitePeopleModalMutation`（`39532083969769717`）在 `variables.input` 上 **零字段差异**；原生 UI 同样触发 `4832002` | 该报错系 BM 侧风控/准入限制而非扩展载荷错误；建议将 `4832002`（及 `summary`/`description_raw`）透传至 UI 错误说明，避免误判为协议缺陷 |
| **Probe C** | BM 增加主页报错「主页解析失败 · Hop 1 未返回匹配的主页候选」 | 用户输入裸数字 `profileId` 时，`parseBmAddPageTargets` 将 `query` 设为裸数字，`handleResolveBmPage` 直接把裸数字作为 `value` 发往 Hop 1 `/pages/typeahead/ajax/`，而该端点仅能精确解析完整主页 URL，裸数字固定返回 0 条 | `extension/features/bm-workbench.mjs:454-458`、`extension/transports/bm-session-transport.mjs:2585-2595` | Meta 原生后台输入裸 `profileId` 时 Hop 1 同样返回 `0` 条（原生界面提示「输入 Facebook 公共主页网址有助于精准查找」）；输入 `https://www.facebook.com/profile.php?id={page_profile_id}` 时原生与扩展 Hop 1/Hop 2 均精准返回 `1` 条 | 当 `sourceKind === 'id'`（裸 `profileId`）时，将 Hop 1/Hop 2 检索值 `searchValue` 规范化为 `https://www.facebook.com/profile.php?id=${profileId}`（保留 `expectedProfileId` 用于五项互证） |
| **Probe D** | 移除 BM 内管理人员报错 / 列表缺字段 | ① `BizKitSettingsPeopleTableListPaginationQuery`（`28178642815148308`）扩展仅传 `orderBy: null` 且未带 `__crn`/`__comet_req=11`，仅返回 1 个 chunk（仅含 `__typename` 与 `id`，`node.id` 为 BM 级 `BusinessUser` ID，非个人 `{uid}`，且缺失姓名/邮箱/`businessUserID`）；② `GetBusinessSensitiveActionEnumQuery`（`9664231750291365`）返回 `review_process: "ADDITIONAL_ADMIN_APPROVAL"` 时，扩展在 `reviewProcess !== 'NONE'` 处硬阻断 | `extension/transports/bm-session-transport.mjs:1141-1156, 2216-2227` | 原生 `GetBusinessSensitiveActionEnumQuery` 返回 `"ADDITIONAL_ADMIN_APPROVAL"` 后，原生不走 `BizKitSettingsRemoveBusinessUserMutation`，而是调用 **`RequestBusinessRemoveUserReviewMutation`（`31614402864872078`）** 发起另一位管理员审批流 | ① 补齐列表分页原生参数或仅在 `review_process === 'ADDITIONAL_ADMIN_APPROVAL'` 时改走/引导 `RequestBusinessRemoveUserReviewMutation`（`31614402864872078`）并返回「已提交移除审批请求，待另一位管理员批准」；② 明确 `node.id` 为 `BusinessUser` ID |
| **Probe E** | 个人主页（无归属 BM）广告投放受限权威数据源缺失 | `AccountQualityUserAdvertisingIssuesQuery`（`25277872628510453`）实测返回 `admined_pages.nodes: []`（0 条）；Meta 原生业务支持中心实际使用 **`AccountQualityUserPagesWrapper_UserPageQuery`（`25017863421168325`）** 拉取全部可管理主页（含个人主页与 BM 主页）的 `advertising_restriction_info` | `extension/transports/page-session-transport.mjs:931-1042`、`extension/config/session-contracts.json:264-285` | 原生 `/business-support-home/{uid}/` 发出 `AccountQualityUserPagesWrapper_UserPageQuery`（`25017863421168325`），实测返回全部 38 颗主页（32 个人 + 6 BM），且所有节点 `id` **100% 精确等于 `pageInternalId`** | 将个人主页与全量主页受限状态主数据源升级为 `AccountQualityUserPagesWrapper_UserPageQuery`（`25017863421168325`），按 `pageInternalId` 对齐 `data.userData.pages_can_administer[].advertising_restriction_info` |

---

## 二、Probe A：主页批量授权密码加密公钥解析失败

### 1. 实机复现结果（窗口 A 扩展上下文）

| 请求 URL | `credentials` | HTTP 状态 | 最终路径 | 响应长度 | `extractPasswordPublicKey` 结果 | 关键字段命中 |
| --- | --- | --- | --- | --- | --- | --- |
| `https://www.facebook.com/login/` | `omit` | `200` | `https://www.facebook.com/login/` | `377,409` bytes | `null` | `pubKey`: 无、`PasswordEncryptionKeyStore`: 无、`CAA`: 命中（`CAALoginHomepageLoginForm.react`） |
| `https://www.facebook.com/login.php` | `omit` | `200` | `https://www.facebook.com/login.php` | `378,844` bytes | `null` | 同上，含 CAA 公钥结构 |
| `https://www.facebook.com/` | `omit` | `200` | `https://www.facebook.com/` | `380,405` bytes | `null` | 同上，含 CAA 公钥结构 |
| `https://www.facebook.com/settings/?tab=profile_access` | `include` | `200` | `https://www.facebook.com/settings/` | `904,069` bytes | `null` | 无密码加密公钥（仅见 `BLOKS_PAYLOAD_SIGNING` 签名公钥） |
| `https://business.facebook.com/business/loginpage/` | `omit` | `200` | `https://business.facebook.com/business/loginpage/` | `211,925` bytes | `null` | 无密码加密公钥 |

### 2. `/login/` 响应中实际存在的公钥结构骨架（已脱敏）

`GET https://www.facebook.com/login/`（`credentials: 'omit'`）HTML 中同时存在两类密钥结构，**必须区分**：

1. **Facebook CAA 登录密码加密公钥（目标结构）**：
   ```json
   "password_encryption": {
     "encryption_data": {
       "key_id": 26,
       "public_key": "@pubkey_hex_64@"
     }
   }
   ```
   以及同页另一处等价字段：
   ```json
   "caa_password_encryption_data": {
     "encryption_data": {
       "key_id": 26,
       "public_key": "@pubkey_hex_64@"
     }
   }
   ```
2. **Instagram 加密公钥（干扰项，严禁误匹配）**：
   ```json
   ["InstagramPasswordEncryption", [], {"key_id": "10", "public_key": "@pubkey_hex_64@", "version": "10"}, 7339]
   ```

### 3. 原正则失配原因与可靠抓取方案

- **失配原因**：`extension/transports/password-envelope.mjs:430-435` 中的 4 条正则仅匹配驼峰旧结构 `"pubKey":{"publicKey":"...","keyId":...}`（及反斜杠转义变体）；现网 `pubKey` 与 `PasswordEncryptionKeyStore` 已下线（`CONFIRMED_ABSENT_IN_CAPTURE`），改为蛇形嵌套结构 `caa_password_encryption_data.encryption_data` / `password_encryption.encryption_data`（`key_id` 为整数、`public_key` 为 64 位 hex）。
- **最可靠方案**：继续使用无 Cookie 的 `GET https://www.facebook.com/login/`（`credentials: 'omit'`，响应快且稳定返回 HTTP 200），在 `extractPasswordPublicKey` 中优先匹配 `"caa_password_encryption_data"` 或 `"password_encryption"` 下的 `"encryption_data"` 对象（同时兼容 `key_id` 在前或 `public_key` 在前），并严格要求 `key_id` 为 `0..255` 整数，避免误命中 `InstagramPasswordEncryption`。

---

## 三、Probe B：BM 增加授权平台拒绝操作 (`inviteBmMember · HTTP 200`)

### 1. 扩展复现与精确 `errors[]`

在测试 BM（`{bm_id}`）通过扩展 `inviteBmMember`（`EMPLOYEE`）发起 1 次邀请：
- **请求端点**：`POST https://business.facebook.com/api/graphql/`
- **`friendlyName`**：`BizKitSettingsInvitePeopleModalMutation`
- **`doc_id`**：`39532083969769717`
- **HTTP 状态**：`200`
- **完整响应骨架（脱敏）**：
  ```json
  {
    "data": {
      "business_settings_invite_business_users": null
    },
    "errors": [
      {
        "message": "A server error field_exception occured. Check server logs for details.",
        "severity": "CRITICAL",
        "code": 4832002,
        "api_error_code": 100,
        "summary": "用户无法加入业务账户",
        "description": "无法把这位用户加入业务账户。",
        "description_html": null,
        "description_raw": "无法把这位用户加入业务账户。",
        "is_silent": false,
        "is_transient": false,
        "is_not_critical": false,
        "requires_reauth": false,
        "allow_user_retry": false
      }
    ],
    "extensions": { "is_final": true }
  }
  ```

### 2. Meta 原生后台对照与逐字段 Diff

在同测试 BM 原生人员设置页（`https://business.facebook.com/latest/settings/business_users?business_id={bm_id}`）执行同类 `EMPLOYEE` 邀请（`使用0项资产邀请`）：
- **原生响应结果**：同样返回 **HTTP 200** 与 **`code: 4832002` / `api_error_code: 100` / `summary: "用户无法加入业务账户"` / `description_raw: "无法把这位用户加入业务账户。"`**，原生弹窗提示「系统出现错误，无法发送加入业务资产组合的邀请」。
- **逐字段 Diff 表**：

| 维度 | 扩展 (`inviteBmMember`) | Meta 原生后台 | Diff 结论 |
| --- | --- | --- | --- |
| `friendlyName` | `BizKitSettingsInvitePeopleModalMutation` | `BizKitSettingsInvitePeopleModalMutation` | **一致** |
| `doc_id` | `39532083969769717` | `39532083969769717` | **一致** |
| `variables.input.actor_id` | `{uid}` | `{uid}` | **一致** |
| `variables.input.business_id` | `{bm_id}` | `{bm_id}` | **一致** |
| `variables.input.business_emails` | `["{email}"]` | `["{email}"]` | **一致** |
| `variables.input.invite_origin_surface` | `"MBS_INVITE_USER_FLOW"` | `"MBS_INVITE_USER_FLOW"` | **一致** |
| `variables.input.assets` | `[]` | `[]` | **一致** |
| `variables.input.auto_assign_access` | `false` | `false` | **一致** |
| `variables.input.business_account_task_ids` | `["926381894526285"]` | `["926381894526285"]` | **一致** |
| `variables.input.use_detailed_coded_exception` | `true` | `true` | **一致** |
| `variables.input.expiry_time` | `0` | `0` | **一致** |
| `variables.input.is_spark_permission` | `false` | `false` | **一致** |
| `variables.input.client_timezone_id` | `"Asia/Shanghai"` | `"Asia/Shanghai"` | **一致** |
| 外层 Relay 表单参数 | `__comet_req=1`，无 `__crn` | `__comet_req=11`，`__crn=comet.bizweb.BusinessCometBizSuiteSettingsBusinessUsersRoute`，`__aaid=0`，`__jssesw=1` | 非业务报错原因（两边均返回完全一致的 `4832002`） |

**结论**：`4832002` 系 Meta 平台对目标 BM / 受邀人策略的业务拦截，并非扩展请求载荷错误。

---

## 四、Probe C：BM 增加主页「Hop 1 未返回匹配的主页候选」

### 1. Hop 1 / Hop 2 只读对比矩阵（同一测试 BM `{bm_id}` + 个人测试主页）

| 输入格式 (`value`) | `exclude_owned_pages` | Hop 1 (`/pages/typeahead/ajax/`) HTTP / `entries` 数 | Hop 2 (`/ajax/typeahead/search.php`) HTTP / `entries` 数 | 命中校验 |
| --- | --- | --- | --- | --- |
| 裸数字 `profileId`（`{page_profile_id}`） | `true` | `200` / **`0`** | `200` / `10`（泛文本候选） | Hop 1 为空；Hop 2 全部 10 条均不匹配 `{page_profile_id}` 或 `{page_internal_id}` |
| 裸数字 `profileId`（`{page_profile_id}`） | `false` | `200` / **`0`** | `200` / `10`（泛文本候选） | 同上，调整 `exclude_owned_pages` 无效 |
| 完整 URL（`https://www.facebook.com/profile.php?id={page_profile_id}`） | `true` | `200` / **`1`** | `200` / **`1`** | **精准命中**：Hop 1 `uid === pageInternalId`；Hop 2 `uid === id === pageInternalId` 且 `path` 含 `{page_profile_id}` |
| 完整 URL（`https://www.facebook.com/profile.php?id={page_profile_id}`） | `false` | `200` / **`1`** | `200` / **`1`** | 同上，精准命中 |
| 裸数字 `pageInternalId`（`{page_internal_id}`） | `true` | `200` / **`0`** | `200` / `11` | Hop 1 为空；Hop 2 第 0 条命中 `uid === id === pageInternalId` |
| 裸数字 `pageInternalId`（`{page_internal_id}`） | `false` | `200` / **`0`** | `200` / `11` | 同上 |

**单条脱敏键结构**：
- **Hop 1 命中节点键类型**：`{ category: "string", uid: "number", text: "string", photo: "string", type: "string" }`（`uid` 为 `pageInternalId`）。
- **Hop 2 命中节点键类型**：`{ uid: "number", id: "number", is_unowned: "boolean", type: "string", text: "string", path: "string", connected_page: "boolean", ... }`（`uid`/`id` 均为 `pageInternalId`，`path` 含 `profile.php?id={page_profile_id}`）。

### 2. Meta 原生后台抓包对照

在 `https://business.facebook.com/latest/settings/pages?business_id={bm_id}` 点击「添加 → 添加现有的 Facebook 公共主页」，打开弹窗时先触发：
- `useBIActorSpokeQueryQuery`（`doc_id: 9703665209721350`，`variables: { entity_id: "{bm_id}", action: "ADD_ASSETS" }`）
- `BizKitSettingsClaimPageStepperModalQuery`（`doc_id: 39646965461584890`，`variables: { business_id: "{bm_id}", isManagingExistingPage: false }`）

随后在输入框依次键入裸 `{page_profile_id}` 与完整 URL `https://www.facebook.com/profile.php?id={page_profile_id}`，**原生后台发出的端点与参数与扩展完全一致**：
- 输入裸 `{page_profile_id}`：`POST /pages/typeahead/ajax/?business_id={bm_id}`（`exclude_owned_pages=true`）返回 **`entriesCount: 0`**；`POST /ajax/typeahead/search.php?business_id={bm_id}` 返回 `entriesCount: 10`（泛匹配）。原生输入框下方亦提示「输入 Facebook 公共主页网址有助于精准查找」。
- 输入完整 URL：`POST /pages/typeahead/ajax/?business_id={bm_id}`（`exclude_owned_pages=true`）返回 **`entriesCount: 1`**；`POST /ajax/typeahead/search.php?business_id={bm_id}` 返回 **`entriesCount: 1`**，列表立即展示候选主页。

**代码根因**：`extension/features/bm-workbench.mjs:454-458` 对裸数字输入设置 `query = token`，导致 `bm-session-transport.mjs:2594` 中 `rawQuery` 非空并覆盖了 `https://www.facebook.com/profile.php?id=${expectedProfileId}` 拼接逻辑。

---

## 五、Probe D：移除 BM 内管理人员报错 (`removeBmMember`)

### 1. 成员列表节点 ID 与扩展响应现状

1. **扩展调用 `BizKitSettingsPeopleTableListPaginationQuery`（`28178642815148308`）现状**：
   - 扩展传入 `orderBy: null, first: 20`（无 `__crn`、无 `__comet_req=11`），响应仅包含 `chunkCount: 1`。
   - 节点骨架仅为 `{ __typename: "BusinessUser", id: "{id_a}" }`：`node.businessUserID`、`actionsColumn.businessUserID`、`nameColumn`、`statusColumn` 均未随 Relay `@defer` 返回（均为 `null`/缺省），且 **`{id_a}` 为 BM 域下的 `BusinessUser` ID，而非当前账号个人 UID `{uid}`**（同时导致 `isCurrentAccountMember` 无法从名称/邮箱/UID 识别自身）。
2. **扩展执行 `removeBmMember` 捕获结果**：
   - 先发出 `GetBusinessSensitiveActionEnumQuery`（`doc_id: 9664231750291365`）：
     ```json
     {
       "reviewParams": {
         "action_type": "BUSINESS_REMOVE_USER",
         "business_id": "{bm_id}",
         "remove_user_params": { "target_user_id": "{id_a}" }
       },
       "roleRequestId": "",
       "isNotAddAdmin": true
     }
     ```
   - 平台返回：
     ```json
     {
       "data": {
         "xfb_business_sensitive_action_review": {
           "review_process": "ADDITIONAL_ADMIN_APPROVAL"
         }
       }
     }
     ```
   - 扩展代码 `bm-session-transport.mjs:2219-2227` 硬性要求 `reviewProcess === 'NONE'`，直接返回 `ITEM_FAILED`（`"敏感操作预审未放行，已阻断移除管理员"`），未发出 `BizKitSettingsRemoveBusinessUserMutation`（`23932916982960697`）。

### 2. Meta 原生后台移除对照（零广告账户操作）

在 `https://business.facebook.com/latest/settings/business_users?business_id={bm_id}` 对授权测试成员点击「更多 → 移出业务资产组合 → 移除」：
1. **第一步预审**：原生同样发出 `GetBusinessSensitiveActionEnumQuery`（`9664231750291365`），入参与扩展完全一致，同样返回 `review_process: "ADDITIONAL_ADMIN_APPROVAL"`。
2. **第二步写入（关键 Diff）**：原生在 `ADDITIONAL_ADMIN_APPROVAL` 下 **不调用** `BizKitSettingsRemoveBusinessUserMutation`（`23932916982960697`），而是调用：
   - **`friendlyName`**：`RequestBusinessRemoveUserReviewMutation`
   - **`doc_id`**：`31614402864872078`
   - **`variables`**：
     ```json
     {
       "business_user_id": "{id_a}",
       "verification": "ADDITIONAL_ADMIN_APPROVAL"
     }
     ```
   - **响应骨架（脱敏）**：
     ```json
     {
       "data": {
         "xfb_business_settings_request_business_remove_user_review": {
           "__typename": "BusinessRemoveUserReview",
           "id": "{id}",
           "show_passkey_upsell_flow": false,
           "target_business_user": {
             "has_permission_change_under_integrity_review": false,
             "has_admin_removal_under_integrity_review": true,
             "id": "{id_a}",
             "pending_business_sars": [
               {
                 "action_type": "BUSINESS_REMOVE_USER",
                 "review_id": "{id}",
                 "review_type": "ADDITIONAL_ADMIN_APPROVAL"
               }
             ],
             "can_viewer_remove_result": {
               "did_pass_policy": false,
               "reason_chain": [{ "name": "DenyIfUserRemovalUnderIntegrityReviewRule" }]
             },
             "business": { "id": "{bm_id}" }
           }
         }
       }
     }
     ```
   - 原生随后刷新列表 `BizKitSettingsPeopleTableListPaginationQuery`（`28178642815148308`），使用 `orderBy: "MOST_RECENTLY_CREATED"`, `first: 10`, `__comet_req: "11"`, `__crn: "comet.bizweb.BusinessCometBizSuiteSettingsBusinessUsersRoute"`，并返回了 `@defer` 分片。

---

## 六、Probe E：主页「广告权限 / 广告投放受限」权威数据源（100% 只读，忽略 `promotion_eligible`）

### 1. 现有契约双查询实测

1. **`AccountQualityBusinessAdvertisingIssuesQuery`（`doc_id: 27708385888845923`）**：
   - 入参：`{ assetOwnerId: "{bm_id}", startTime: <unix_ts_90d_ago> }`
   - 实测返回 `owned_pages.nodes` 与 `client_pages.nodes`，**所有匹配节点的 `id` 100% 精确等于 `/me/accounts` 的 `pageInternalId`（`row.id`）**，而非 `profileId`（`additional_profile_id`）。
   - 真实字段值样本：
     - 正常主页：`advertising_restriction_info: { is_restricted: false, status: "NOT_RESTRICTED", restriction_date: null, restriction_type: null }`
     - 受限合作主页：`advertising_restriction_info: { is_restricted: true, status: "VANILLA_RESTRICTED", restriction_date: null, restriction_type: "AT_RISK" }`
2. **`AccountQualityUserAdvertisingIssuesQuery`（`doc_id: 25277872628510453`）**：
   - 入参：`{ startTime: <unix_ts_90d_ago> }`
   - 实测返回 `data.assetOwnerData: { ad_accounts: ..., admined_pages: { nodes: [] } }`——**虽然账号下有 32 颗个人主页，但 `admined_pages.nodes` 返回 0 条**，无法覆盖个人主页。

### 2. Meta 原生业务支持中心权威查询抓包

访问 `https://business.facebook.com/business-support-home/{uid}/`（个人账号视角）捕获到原生实际用于展示全部个人/BM 主页广告受限状态的 GraphQL 查询：

- **`friendlyName`**：`AccountQualityUserPagesWrapper_UserPageQuery`
- **`doc_id`**：`25017863421168325`
- **HTTP 状态**：`200`
- **递归 `variables`**：
  ```json
  {
    "assetOwnerId": "{uid}"
  }
  ```
- **响应骨架（脱敏）**：
  ```json
  {
    "data": {
      "userData": {
        "pages_can_administer": [
          {
            "name": "{page_name}",
            "id": "{page_internal_id}",
            "profile_pic_uri": "@redacted_url@",
            "owner_business": { "name": "{bm_name}", "id": "{bm_id}" },
            "ads_conversion_experiences_info": {
              "is_penalized": false,
              "is_in_probation": false,
              "is_banned": false,
              "penalty_start_time": 0,
              "probation_start_time": 0,
              "banning_start_time": 0
            },
            "advertising_restriction_info": {
              "is_restricted": false,
              "ids_issue_ent_id": null,
              "restriction_date": null,
              "restriction_type": null,
              "status": "NOT_RESTRICTED"
            },
            "page_quality_uri": "https://www.facebook.com/page_status/{page_internal_id}/?referrer=unknown",
            "viewer_has_core_app_access_to_profile_plus": true,
            "is_pro_mode_profile": false
          }
        ],
        "id": "{uid}"
      }
    }
  }
  ```
- **实测覆盖率与 ID 映射验证（38 / 38 全覆盖）**：
  - `totalReturned`: `38`（个人主页 `32` 颗 + BM 归属主页 `6` 颗，`nullRestrictionCount: 0`）。
  - **节点 `id` 对齐结果**：`38 / 38` 全部精确等于 `/me/accounts` 的 `pageInternalId`（`profileId: 0`、`neither: 0`）。
  - **个人主页真实受限样本**：
    - `VANILLA_RESTRICTED` + `restriction_type: "SOME_ISSUES"`（`is_restricted: true`）
    - `VANILLA_RESTRICTED` + `restriction_type: "AT_RISK"`（`is_restricted: true`）
    - `APPEAL_REJECTED` + `restriction_type: "ALE"` + `restriction_date: "2026-10-10"`（`is_restricted: true`）
    - `NOT_RESTRICTED`（`is_restricted: false`）

---

## 七、安全合规、清理记录与门禁确认

1. **零广告账户操作确认**：本轮全部测试仅涉及登录页只读抓取、BM 成员邀请/移除预审与审批请求对比、BM 主页类型预检解析、业务支持中心只读查询，**严禁且未执行任何广告账户分配、移除、编辑或状态变更操作**。
2. **测试现场清理记录**：
   - **Probe A / E**：100% 只读，无任何写状态残留。
   - **Probe B**：扩展与原生均返回 `4832002` 未发出邀请，无待处理邀请残留。
   - **Probe C**：仅执行 typeahead 解析对照，未点击提交认领/申请，无主页归属变更残留。
   - **Probe D**：扩展被 `reviewProcess !== 'NONE'` 阻断未发起写请求；原生对照在授权测试 BM 产生 1 条 `BusinessRemoveUserReview`（`ADDITIONAL_ADMIN_APPROVAL`，需另一位管理员审批，成员未被即时移出）。
3. **临时目录与源码边界**：`extension/`、`tests/`、`scripts/`、`docs/`、`qa/` 零修改；`%TEMP%\ag-cap-w8\` 已永久删除；无任何 `.har` 或原始网络转储落盘至仓库。
4. **静态门禁确认**：`node scripts/check.mjs --static-only` 已执行并通过（退出码 `0`，`findings: 0`）。
