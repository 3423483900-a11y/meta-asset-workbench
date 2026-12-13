# BM 剩余写契约（接入 BM / 移除成员 / 移除共享广告账户）

- 抓包时间：2026-12-02 16:42–17:51（Asia/Shanghai，含 Step 3 现网抓包 + Step 1 补抓与只读回查）
- 唯一授权测试 BM：`{bm_name}` / `{bm_id}`
- 账号：`{uid_a}`（ADMIN，窗口 A，CDP 9222）、`{uid_b}`（`{email_b}`，窗口 B，CDP 9223）
- 装置：Chrome 158，双本机 CDP 连接（`9222` + `9223`）；`Network.enable(maxPostDataSize)` 监听完整请求、重定向与响应体
- 脱敏：`{bm_name}` / `{bm_id}` / `{owner_bm}` / `{uid_a}` / `{uid_b}` / `{email_b}` / `{person_name}` / `@invite_token@` / `{invite_id}` / `@invite_join_id@` / `@join_id@` / `@mma_qpl_join_id@` / `{member_id}` / `{ad_account_id}` / `{asset_ui_id}` 为占位；`doc_id`、`friendlyName`、`task_id`、枚举与固定常量原样保留

---

## §1 接入 BM（`readBmInvitation` + `acceptBmInvitation`）

### 1.1 结论表

| 项 | 观测 |
|---|---|
| 接受端点 | `POST https://business.facebook.com/business/invitation/login/` |
| 是否 GraphQL | **否**：普通表单 POST，`friendlyName` / `doc_id` / `variables` 全部 **CONFIRMED_ABSENT_IN_CAPTURE** |
| 内容类型 | `application/x-www-form-urlencoded`（请求头含 `x-fb-lsd`、`x-asbd-id`、`x-fb-entry-nonce`、`x-fb-qpl-active-flows`） |
| 鉴权 | **Cookie 会话** + 表单内一次性反 CSRF 令牌（`fb_dtsg`、`jazoest`、`lsd`）；无 `Authorization: Bearer`，无 EAA 访问令牌 |
| HTTP 状态 | **`200`**（无 `302` 重定向，`redirectsCount = 0`） |
| 响应 `Content-Type` | `application/x-javascript; charset=utf-8` |
| 响应体骨架 | XSSI 前缀 + Meta 异步 JSON 信封：`for (;;);{"__ar":1,"rid":"@rid@","payload":{},"lid":"@lid@"}` |
| 成功判定 | `POST /business/invitation/login/` 返回 HTTP `200` 且 `__ar === 1`、`payload: {}`（无 error 字段），随后前端导航至 `https://business.facebook.com/?business_id={bm_id}` → `302` 落地 `https://business.facebook.com/latest/home?nav_ref=bm_home_redirect&business_id={bm_id}` |
| 失败/拒绝 | 本轮未触发；`role_request_status` 类字段在本端点载荷中不存在 |

### 1.2 端到端链路（全部占位化）

1. 打开 `https://business.facebook.com/invitation/?token=@invite_token@`
2. 未建立 business 会话时 **302** 到 `/business/loginpage/?next=<上一步含 chosen_account_type=1&invite_join_id=@invite_join_id@ 的 URL 编码>&login_options[0]=FB&login_options[1]=SSO&invite_business_name={bm_name}&from_ig_multi_admin_invite=0&is_from_invitation_flow=1&invite_join_id=@invite_join_id@`
3. 点「用 Facebook 继续」→ `GET /business/loginrequest/fb/?next=...` → **302** 回跳 `/invitation/?token=@invite_token@&chosen_account_type=1&invite_join_id=@invite_join_id@&biz_login_source=biz_unified_f3_fb_login_button&join_id=@url_join_id@`
4. 三步向导（纯 React 客户端渲染）：`1/3` 姓名+公司邮箱 → `2/3` 查看业务信息（只读展示，含创建日期/公司验证状态）→ `3/3` 查看并接受邀请
5. 点「接受邀请」→ `POST /business/invitation/login/`（HTTP `200`，`for (;;);{"__ar":1,"rid":"@rid@","payload":{},"lid":"@lid@"}`）→ 前端跳 `/?business_id={bm_id}` → **302** 到 `/latest/home?nav_ref=bm_home_redirect&business_id={bm_id}`

### 1.3 `POST /business/invitation/login/` 完整表单键名清单（共 27 键，按实测顺序）

| # | 键名 | 存在性 | 值类型 / 字面常量 / 语义 |
|---|---|---|---|
| 1 | `first_name` | 含 | `string`（向导 1/3 必填） |
| 2 | `last_name` | 含 | `string`（向导 1/3 必填） |
| 3 | `invitation_token` | 含 | `string` `@invite_token@`（来自 URL `token`） |
| 4 | `receive_marketing_messages` | 含 | **JS 布尔字面量字符串 `"false"`**（未勾选时；非 `1`/`0`/`on`） |
| 5 | `user_preferred_business_email` | 含 | `string`（向导 1/3 填写或预填的业务邮箱） |
| 6 | `join_id` | 含 | `uuid`（**实测严格等于** `invite_join_id`） |
| 7 | `mma_qpl_join_id` | 含 | `uuid`（前端独立生成的 QPL 追踪 UUID，与 `join_id` / `invite_join_id` 均不同） |
| 8 | `__user` | **含** | `string` `{uid_b}` |
| 9 | `__a` | **含** | `string` `"1"` |
| 10 | `__req` | 含 | `string`（请求计数） |
| 11 | `__hs` | 含 | `string`（Haste session） |
| 12 | `dpr` | 含 | `string` `"2"`（设备像素比） |
| 13 | `__ccg` | 含 | `string`（连接等级） |
| 14 | `__rev` | 含 | `string`（前端版本） |
| 15 | `__s` | 含 | `string`（session 标识） |
| 16 | `__hsi` | 含 | `string`（Haste session ID） |
| 17 | `__dyn` | 含 | `string`（模块位图） |
| 18 | `__hsdp` | 含 | `string` |
| 19 | `__hblp` | 含 | `string` |
| 20 | `fb_dtsg` | **含** | `string` `@redacted_secret@` |
| 21 | `jazoest` | **含** | `string` `@redacted_secret@` |
| 22 | `lsd` | **含** | `string` `@redacted_secret@` |
| 23 | `__spin_r` | 含 | `string` |
| 24 | `__spin_b` | 含 | `string` `"trunk"` |
| 25 | `__spin_t` | 含 | `string` |
| 26 | `__jssesw` | 含 | `string` |
| 27 | `qpl_active_flow_ids` | 含 | `string`（QPL 活跃流 ID 列表） |

> 明确缺失项（Comet GraphQL 常见键在本普通表单 POST 中**不含**）：`av` = **不含**、`__aaid` = **不含**、`__bid` = **不含**、`__csr` = **不含**、`__sjsp` = **不含**、`__comet_req` = **不含**、`__crn` = **不含**。

### 1.4 四个透传参数与 UUID 对应关系（实测逐项比对）

| 参数 | 位置与对应关系 |
|---|---|
| `chosen_account_type` | `1`，仅驻留 URL，不进 POST body |
| `biz_login_source` | `biz_unified_f3_fb_login_button`，仅驻留 URL，不进 POST body |
| `invite_join_id`（URL）与 `join_id`（POST） | `POST.join_id === GET /invitation/ URL.invite_join_id === GET /business/loginpage/ URL.invite_join_id === SSR props.inviteJoinID === SSR props.joinID`（五者同值）；**不等于** `GET /invitation/ URL.join_id` |
| `join_id`（URL） | 仅驻留 `GET /invitation/` URL 的独立 UUID（`!== POST.join_id`、`!== POST.mma_qpl_join_id`） |
| `mma_qpl_join_id`（POST） | 独立生成的客户端 UUID（`!== POST.join_id`、`!== URL.join_id`、`!== URL.invite_join_id`） |

### 1.5 `GET /invitation/` HTML 与 SSR `props` 核实（`readBmInvitation`）

1. **HTML `<form>` / `<input>` 盘点**：
   - `<form>` 数量：**`0`**
   - `<input>` 数量：**`0`**
   - `<input type="hidden">` 数量：**`0`**
   - 机制：邀请页是 **BigPipe 服务端渲染 + React 客户端表单**（无静态 `<form>`/`<input>` DOM 节点，0 条客户端 GraphQL 读取请求）；反 CSRF 令牌与登录态通过 BigPipe 内联脚本下发（`DTSGInitialData`、`LSD`、`jazoest`、`CurrentUserInitialData`、`CurrentBusinessUser` 全部存在）。
2. **`BusinessInvitationPageView.react` SSR `props` 完整脱敏骨架（29 个字段）**：

```json
{
  "businessID": "{bm_id}",
  "businessName": "{bm_name}",
  "businessCreationTime": 1792010310,
  "businessLegalName": null,
  "businessCountry": null,
  "businessPrimaryPage": null,
  "businessWebsite": null,
  "businessProfilePictureURI": "https://scontent.fbcdn.net/@redacted@",
  "businessVerificationStatus": "not_verified",
  "isMixedPermsAutoInvitation": false,
  "isIdInvitation": false,
  "isMMAInvitation": false,
  "isExternalMMAInvitation": false,
  "inviteeEmail": "{email_b}",
  "inviteID": "{invite_id}",
  "inviteCanBeAcceptedByIG": false,
  "inviterName": "{person_name}",
  "inviteJoinID": "@invite_join_id@",
  "highestFollowerAssetCount": 0,
  "locale": "中文(简体)",
  "mmaAccountEmail": null,
  "mmaAccountProfilePictureURI": null,
  "requestStatus": 1,
  "redirectURI": null,
  "joinID": "@invite_join_id@",
  "token": "@invite_token@",
  "userName": "{person_name}",
  "userOrgName": null,
  "shouldShowEmailVerificationModal": false
}
```

> 边界修正与 `CONFIRMED_ABSENT_IN_CAPTURE`：
> - 上一轮基于 DOM 文案的核查误判 `business_id` 与状态缺失；本轮直接提取 BigPipe `BusinessInvitationPageView.react` SSR `props` 实证：**`businessID`、`businessName`、`inviteID`、`inviteeEmail`、`requestStatus`（`1`）、`userName`、`inviteJoinID`、`joinID`、`token` 全部在 SSR 载荷中存在**；
> - `invited_user_id`（受邀人个人数字 UID）在邀请页 SSR 载荷与 HTML 中仍为 **CONFIRMED_ABSENT_IN_CAPTURE**。

### 1.6 回查

接受后 B 窗口落地到 `?business_id={bm_id}` 首页；A 窗口只读重载人员表（`business_users?business_id={bm_id}`），`BusinessUser` 行数由 `4` 变为 `5`（`BusinessRoleRequest` 为 `0`）→ 接入成功。

---

## §2 移除成员（`removeBmMember`）

> 注：本轮按操作员指令未重跑 Step 2，保留 16:42–16:55 已验活契约。

### 2.1 请求链（同一动作连发 3 条）

| # | friendlyName | doc_id | 作用 |
|---|---|---|---|
| 1 | `GetBusinessSensitiveActionEnumQuery` | `9664231750291365` | 敏感动作预审（只读语义） |
| 2 | `BizKitSettingsRemoveBusinessUserMutation` | `23932916982960697` | **目标写** |
| 3 | `BizKitSettingsPeopleTableListPaginationQuery` | `28178642815148308` | 列表刷新（只读） |

端点统一 `POST https://business.facebook.com/api/graphql/`，鉴权 Cookie 会话（无 EAA token）。

### 2.2 预审请求 `variables`（递归）

```json
{
  "reviewParams": {
    "action_type": "BUSINESS_REMOVE_USER",
    "business_id": "{bm_id}",
    "remove_user_params": { "target_user_id": "{member_id}" }
  },
  "roleRequestId": "",
  "isNotAddAdmin": true
}
```

回执：`data.xfb_business_sensitive_action_review.review_process = "NONE"`（= 无需人工审查，可继续）。

### 2.3 目标写 `variables`（递归，逐键）

```json
{
  "businessID": "{bm_id}",
  "businessUserID": "{member_id}",
  "surfaceParams": {
    "entry_point": "BIZWEB_SETTINGS_PEOPLE_TAB",
    "flow_source": "BIZ_WEB",
    "tab": "BUSINESS_USERS"
  }
}
```

### 2.4 回执骨架

```json
{
  "data": {
    "business_settings_remove_business_user": {
      "removed_business_user_id": "{member_id}"
    }
  },
  "extensions": {
    "server_metadata": {
      "request_start_time_ms": 0,
      "time_at_flush_ms": 0
    },
    "is_final": true
  }
}
```

成功判定：`data.business_settings_remove_business_user.removed_business_user_id` 存在且等于入参 `businessUserID`。

### 2.5 入参 ID 语义

- 成员：**`businessUserID`**，BM 域内 14 位纯数字；列表节点里 `id` 与 `businessUserID` 同值，两者可互换使用。
- BM：`businessID`，16 位纯数字。
- `business_id` / `businessID` 两种大小写在不同 doc 中各自固定，不可混用。

### 2.6 与历史契约的差异与操作边界

- 列表刷新用的 `BizKitSettingsPeopleTableListPaginationQuery` 实测 `doc_id = 28178642815148308`；历史记录中的 `26929347616691112` 应标 **RETIRED**。
- 移除后服务端约 7 s 才 flush，紧接着的列表刷新可能仍带旧行；**必须以再次只读重载为准**。

---

## §3 移除共享广告账户（`removeBmAdAccount`）

### 3.1 盘点与目标选择

页面：`https://business.facebook.com/latest/settings/ad_accounts?business_id={bm_id}`

- 写入前只读盘点：共 **10** 个唯一广告账户，**自有（`owned`）= 0**，**共享（`AGENCY` / `client`，`ownerIsSelf = false`）= 10**（8 个启用、2 个已停用）。
- 授权目标：第 10 项已停用共享广告账户 `{owner_bm}-XM-HotShort(ios)-2-{bm_name}-10.19+8`（仅点击 **移除 → 确认 1 次**，未触碰任何自有账户）。

### 3.2 请求链与传输通道（实测）

| # | friendlyName | doc_id | 作用 |
|---|---|---|---|
| 1 | `BizKitSettingsRemoveAdAccountMutation` | `24277713691817857` | **目标写** |
| 2 | `BusinessCometUnifiedSelectorQuery` | `25095425570047468` | 业务范围选择器刷新 |
| 3 | `BizKitSettingsBusinessAssetsListPaginationQuery` | `28742733598710547` | 广告账户列表刷新（只读） |

- **端点**：`POST https://business.facebook.com/api/graphql/`
- **内容类型**：`application/x-www-form-urlencoded`（请求头含 `x-fb-friendly-name: BizKitSettingsRemoveAdAccountMutation`）
- **鉴权**：**Cookie 会话** + 表单内一次性反 CSRF 令牌（`fb_dtsg`、`jazoest`、`lsd`）；无 `Authorization: Bearer`，无 EAA 访问令牌
- **历史 REST 端点对比**：历史线索 `POST adsmanager-graph.facebook.com/v16.0/{bm_id}/client_ad_accounts`（`method=delete` / `adaccount_id=act_{id}`）在 BizKit 现网 UI 操作中**未触发**（**CONFIRMED_ABSENT_IN_CAPTURE**）；当前网页端实际走 BizKit GraphQL Mutation。

### 3.3 目标写 `variables`（递归，逐键）

```json
{
  "adAccountID": "{ad_account_id}",
  "businessID": "{bm_id}"
}
```

- `adAccountID`：**16 位纯数字**广告账户编号（**不带 `act_` 前缀**，也非 URL 中的 14 位 `selected_asset_id`）。
- `businessID`：**16 位纯数字** BM ID。

### 3.4 目标写回执骨架与双 ID 关键差异

```json
{
  "data": {
    "business_settings_remove_ad_account": {
      "removed_admarket_id": "{asset_ui_id}"
    }
  },
  "extensions": {
    "server_metadata": {
      "request_start_time_ms": 0,
      "time_at_flush_ms": 0
    },
    "is_final": true
  }
}
```

- **成功判定**：HTTP `200` 且 `data.business_settings_remove_ad_account.removed_admarket_id` 为非空字符串。
- **双 ID 语义差异（重要）**：入参 `adAccountID` 是 **16 位广告账户编号（`{ad_account_id}`）**，而回执 `removed_admarket_id` 返回的是 **14 位 UI 资产节点编号（`{asset_ui_id}`，对应 URL `selected_asset_id`）**，二者数值不同，**严禁将 `removed_admarket_id === adAccountID` 作为唯一成功判据**。

### 3.5 伴随列表刷新 `BizKitSettingsBusinessAssetsListPaginationQuery` `variables`（递归，逐键）

```json
{
  "assetFilters": {
    "ad_account_statuses": [
      "ACTIVE",
      "DISABLED",
      "IN_GRACE_PERIOD",
      "PENDING_CLOSURE",
      "PENDING_RISK_REVIEW",
      "PENDING_SETTLEMENT",
      "UNSETTLED"
    ]
  },
  "assetTypes": [
    "AD_ACCOUNT"
  ],
  "businessID": "{bm_id}",
  "count": 12,
  "cursor": null,
  "globalFilters": null,
  "includeDiscoveryAssets": true,
  "orderBy": null,
  "searchTerm": null,
  "id": "{bm_id}"
}
```

### 3.6 回查

等待约 8 s 后在窗口 A 只读重载 `https://business.facebook.com/latest/settings/ad_accounts?business_id={bm_id}`：唯一广告账户节点数由 **`10` 降为 `9`**，目标账户名称与编号在页面与 SSR 载荷中均已消失 → 移除成功。

---

## §4 纪律核对

- [x] 严格串行执行：Step 3 抓包与只读回查（`10 -> 9`）完成后，再串行执行 Step 1 补抓与只读回查（`4 -> 5`）；Step 2 按指令未重跑
- [x] 单次最小写入：每次写操作仅触发 1 次，无重试、无批量、无翻页
- [x] 零触碰红线：未触碰任何其他 BM、其他成员或任何自有广告账户（`owned = 0`）
- [x] 零凭证与零真实值：未记录 Cookie、`fb_dtsg`、`lsd`、`jazoest`、EAA 令牌、密码、真实数字 ID、真实邮箱、真实 BM 名或邀请令牌原文
- [x] 临时产物永久删除与静态门禁验收

**本文件零真实数字 ID、零邮箱、零 BM 名、零邀请令牌、零凭证。**
