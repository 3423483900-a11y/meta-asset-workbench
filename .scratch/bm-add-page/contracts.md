# BM「增加主页」两条契约 · 实测结果（脱敏）

- 目标 BM：`{bm_name}` / `{bm_id}`
- 路由：`https://business.facebook.com/latest/settings/pages?business_id={bm_id}`
- 结果：**分支①、分支②均已在现网成功执行一次**。分支①命中账号级敏感操作 2FA（邮箱验证码），验证通过后写入成功；分支②在同一会话内未再触发 2FA，申请自动获批。
- 脱敏：`{bm_id}`、`{page_id}`、`{uid}`、`@token@`、`@encrypted_context@`、`{masked_email}` 为占位。

---

## 1. 传输与鉴权（两分支共用）

| 项 | 实测值 |
|---|---|
| 端点 | `POST https://business.facebook.com/api/graphql/`（带 `_callFlowletID` / `_triggerFlowletID` / `qpl_active_e2e_trace_ids`） |
| `graph.facebook.com` | 两条分支均**未使用** |
| 鉴权 | 浏览器 Cookie 会话 + 体内一次性令牌；无 Bearer |
| 体内基座 | `av={uid}`、`__user={uid}`、`__bid={bm_id}`、`__a=1`、`__req`、`__hs`、`__dyn`、`__csr`、`__rev`、`__spin_r`、`__spin_b`、`__spin_t`、`dpr`、`__ccg`、`fb_dtsg=@token@`、`jazoest=@token@`、`lsd=@token@`、`__comet_req=11`、`__crn=comet.bizweb.BusinessCometBizSuiteSettingsPagesRoute`、`fb_api_caller_class=RelayModern`、`server_timestamps=true` |
| 头 | `Content-Type: application/x-www-form-urlencoded`；`X-FB-LSD`=体内 `lsd`；`X-FB-Friendly-Name`=体内 friendly |
| 标识 | 服务端以 `doc_id` 为准；`fb_api_req_friendly_name` 是归因字段 |

---

## 2. 分支①「获取归属权」——成功（含 2FA）

### 2.1 路径

`添加 → 添加现有的 Facebook 公共主页 → 输入主页 → 选中建议项 → 下一页 → 勾选条款 → 认领公共主页`

### 2.2 2FA 闸门（第一次敏感写必触发）

提交后弹 `Two Step Verification / 请检查你的邮箱`（`{masked_email}`），自动发码：

```
POST /api/graphql/?_callFlowletID={x}&_triggerFlowletID={y}&...
friendly: useTwoStepVerificationSendCodeMutation
doc_id: 27297512486584094
variables: {"encryptedContext":"@encrypted_context@","challenge":"EMAIL","maskedContactPoint":"{masked_email}"}
→ {"data":{"xfb_two_step_verification_send_notification":{"is_success":true,"error_message":null}}}
```

提交验证码：

```
friendly: useTwoFactorLoginValidateCodeMutation
doc_id: 29046425138349150
variables: {"code":{"sensitive_string_value":"{code}"},"method":"EMAIL","flow":"SECURED_ACTION",
            "encryptedContext":"@encrypted_context@","maskedContactPoint":"{masked_email}",
            "next_uri":null,"shared_prefs_data":"{base64_ui_state}"}
```

- 弹窗内还有一个 `input[type=submit]`（即「继续」，输入前 `disabled`）；填码走原生 setter + `input`/`change` 事件即可让 React 接收。
- 验证通过后自动继续原操作，并伴随 `AfadSurveyEventLogMutation`（`24651299484567412`）、`usePasskeyUpsellEligibilityCheckMutation`（`24998666569801021`）等旁路埋点。

### 2.3 认领写入（核心契约）

```
friendly: BizKitSettingsClaimPageMutation
doc_id: 27720923774230959
variables: {
  "businessID": "{bm_id}",
  "pageID": "{page_internal_id}",          // 主页内部 ID，与 profile.php?id= 不同
  "claimingEntryPoint": "BIZWEB_SETTINGS",
  "igAuthCode": "",
  "igOIDCToken": "",
  "shouldRemoveDirectUsersBeforeClaiming": "KEEP",
  "selectedFBUserID": null,
  "isMMAPageTransfer": false,
  "qplJoinID": "{uuid}"
}
```

注意：`pageID` 用的是主页**内部 ID**，不等于 `profile.php?id=` 里的那个 ID（本次实测两者取值不同，已统一脱敏为 `{page_internal_id}` / `{page_profile_id}`）。做自动化时两套 ID 都要能拿到。

### 2.4 成功判定（实测）

| 证据 | 值 |
|---|---|
| 按钮 | `正在加载 认领公共主页 [disabled]` → 弹窗关闭/刷新 |
| URL | 变为 `...&selected_asset_id={page_internal_id}&selected_asset_type=page` |
| 列表 | 不再是「未添加任何公共主页」，出现该主页名 |
| 文案 | 页面内出现「成功」提示 |
| 响应体 | 未取到（本次 getResponseBody 返回 null，不影响 UI 判定） |

---

## 3. 分支②「申请访问权限」——成功，自动获批

### 3.1 路径

`添加 → 申请 Facebook 公共主页的共享访问权限 → 输入主页 → 下一页 → 选权限（广告、成效分析）→ 确认`

### 3.2 2FA

同一会话紧接着执行，**未再弹 2FA**（观察：①的敏感操作验证通过后，会话进入受信窗口；不保证长期成立）。

### 3.3 成功判定（实测）

- 对话框：`成功！你已共享公共主页`
- 正文：`你已拥有公共主页{page_name}的完全控制权。你的申请已自动获批。`
- URL：`...&selected_asset_id={page_internal_id_2}&selected_asset_type=page`
- 步骤条：`选择公共主页 完成 / 选择访问权限 完成 / 完成 待处理`

### 3.4 未采集项（第二轮已补齐）

分支②的写入 mutation 在第二轮补抓成功，见 [§7](#7-第二轮补抓双-id-解析--分支②写入--2fa-闸门)。

---

## 4. 对照表

| 字段 | ① 获取归属权 | ② 申请访问权限 |
|---|---|---|
| 端点 | `business.facebook.com/api/graphql/` | 同左 |
| 鉴权 | Cookie + `fb_dtsg`/`lsd`/`jazoest` | 同左 |
| 2FA | 必触发（首次敏感写） | 同会话内未触发 |
| 2FA 发码 | `useTwoStepVerificationSendCodeMutation` / `27297512486584094` | — |
| 2FA 校验 | `useTwoFactorLoginValidateCodeMutation` / `29046425138349150` | — |
| 业务写 | `BizKitSettingsClaimPageMutation` / `27720923774230959` | `BizKitSettingsRequestPageAccessMutation` / `10033536553333424` |
| 成功判定 | URL `selected_asset_id` + 列表出现 + 「成功」 | `成功！你已共享公共主页` + `申请已自动获批` |
| 待审批 | 未出现（直接归属） | 未出现（自动获批） |
| 写后回查 | 列表刷新 + URL 跳转 | 同左 |

---

## 5. 2FA 的工程化处理（已验证可复用）

1. 提交后轮询 DOM，出现 `dialog` 内含 `Two Step Verification` 即停手报警（本机弹窗 + 消息）。
2. 不刷新页面：直接用 CDP `Runtime.evaluate` 找到该 dialog 内的文本输入框，原生 setter 写码 + `input`/`change`，再点 `input[type=submit]`。
3. 同一 CDP 会话里开 `Network.enable`，按 `requestWillBeSent` 收集 `/api/graphql` 的 POST，`getResponseBody` 取回执。
4. 判定：`data.<mutation>.*` 无 `errors[]` 即写入通过；UI `selected_asset_id` 变化可作为写后回查。

---

## 6. 清理

- 验证码一次性使用，未落盘。
- 原始抓包仅存在于会话内存，已 `reset_investigation` 清空；临时转储已删。

---

## 7. 第二轮补抓：双 ID 解析 + 分支②写入 + 2FA 闸门

- 时间：2026-12-01 第二轮（单目标、单测试主页）
- 目标 BM：`{bm_name}` / `{bm_id}`
- 测试主页：`{page_name}`，`profile_id = {page_profile_id}`，`page_internal_id = {page_internal_id}`
- 录制：全程单 CDP 会话 `Network.enable` + 逐条 `Network.getResponseBody`，未中途关闭。

### 7.1 ① `profile_id → page_internal_id` 的解析链（只读）

**关键结论：这一步不是 GraphQL，而是两个老 ajax typeahead 端点先做映射，GraphQL 只做详情/预检。**

| # | 端点 | 入参（表单） | 取值路径 |
|---|---|---|---|
| 1 | `POST https://business.facebook.com/pages/typeahead/ajax/?business_id={bm_id}&_callFlowletID={x}&_triggerFlowletID={y}` | `value={主页链接或名称}`、`existing_ids=`、`max_results=15`、`business_id={bm_id}`、`exclude_owned_pages=true`、`include_delegate_pages=true` | `payload.entries[0].uid` = **内部 ID** |
| 2 | `POST https://business.facebook.com/ajax/typeahead/search.php?business_id={bm_id}&_callFlowletID={x}&_triggerFlowletID={y}` | `value={主页链接或名称}`、`filter[0]=page`、`viewer={uid}`、`enable_profile_plus=true`、`get_delegate_page_id=true`、`exclude_owned_pages=true`、`max_results=15`、`include_delegate_pages=true` | `payload.entries[0].uid` / `.id` = **内部 ID**；`.path` = `https://business.facebook.com/{page_profile_id}`；`.is_unowned` = 该 BM 是否已持有 |

- `value` 直接贴主页链接（URL-encoded 后原样发送）即可命中；空 `value` 的探路请求返回空 `entries`。
- 两个端点都会在「弹窗打开」和「输入/选中」各打一次（flowlet ID 不同），必须按 `value` 非空的那一对取值。

**第 3 跳才是 GraphQL 详情（此时入参已经是内部 ID）：**

```
friendly: BizKitSettingsClaimPageSelectionTypeaheadQuery
doc_id:   27128708340114788
variables: {
  "pageID": "{page_internal_id}",
  "businessID": "{bm_id}",
  "isMMAPageClaim": false,
  "isMMAPageTransfer": false
}
```

响应取值路径：

| 路径 | 值 |
|---|---|
| `data.page.id` | `{page_internal_id}`（内部 ID） |
| `data.page.url` | `https://facebook.com/{page_profile_id}`（profile ID 在此回显） |
| `data.page.name` | 主页名 |
| `data.page.ownerBusiness` | `null` = 无其他 BM 持有 |
| `data.page.permission_to_claim_to_business` | `APPROVED` |
| `data.page.business_object_asset_type_variant` | `PROFILE_PLUS_DELEGATE_PAGE`（决定权限 task 集合，见 7.4） |
| `data.page.page_asset_claiming_is_mixed_permission_in_target_business` | `false` |
| `data.page.profilePirctureURI` | 头像（字段名原文即拼作 `Pircture`） |

> 坑：该 query 的 `pageID` 入参是**内部 ID**。想只靠它做映射会拿到空结果，必须先跑 7.1 的 ajax 那一跳。

### 7.2 ② 申请访问权限的写入 mutation（核心）

```
friendly: BizKitSettingsRequestPageAccessMutation
doc_id:   10033536553333424
variables: {
  "input": {
    "actor_id": "{uid}",
    "client_mutation_id": "3",
    "page_id": "{page_internal_id}",
    "permitted_task_ids": ["794616964377599", "270956550540539"],
    "requesting_business_id": "{bm_id}",
    "should_skip_primary_page_check": true
  }
}
```

- `permitted_task_ids` 顺序即「成效分析（`PROFILE_PLUS_ANALYZE`）、广告（`PROFILE_PLUS_ADVERTISE`）」。
- `actor_id` 是**操作员个人 uid**，不是 BM 系统用户。
- 前置只读：`BizKitSettingsRequestPageSelectRoleStepQuery` / `26846567001663749`，`variables = {"businessID":"{bm_id}"}`，返回 `data.business.asset_permission_tasks_ui_configs`（task 目录 + `asset_type_variant_config`），用于把 UI 上的「广告 / 成效分析」翻成 task_id。

### 7.3 响应体：拦截 / 待审批 / 自动获批怎么区分

**被 2FA 拦截（本轮实测，HTTP 200，业务失败在 `errors[]` 里）：**

```json
{
  "data": { "business_settings_request_page_access": null },
  "errors": [{
    "code": 2136001,
    "severity": "CRITICAL",
    "summary": "安全操作",
    "description": {
      "challenge_type": "reauth",
      "account_id": "{uid}",
      "encrypted_context": "@encrypted_context@",
      "sensitive_action": "page_business_addition",
      "use_xfac": false,
      "retry_before_passkey_upsell": true,
      "account_type": 0
    }
  }]
}
```

判定口径：

| 观测 | 含义 |
|---|---|
| `data.business_settings_request_page_access === null` + `errors[0].code === 2136001` + `description.challenge_type === "reauth"` | 被安全验证闸门拦下，**既不是成功也不是待审批**；`description.encrypted_context` 就是后续 2FA 的上下文 |
| `errors[]` 为空且 `data.business_settings_request_page_access` 非空 | 写入通过，按该对象内的审批状态区分自动获批 / 待审批 |
| `data.business_settings_request_page_access` 有值但审批状态为待处理 | 待审批，不能直接记完成 |

- 本轮业务结果：写后 UI `成功！你已共享公共主页` / `你已拥有公共主页…的完全控制权。你的申请已自动获批。`，写后 URL 变为 `...&selected_asset_id={page_internal_id}&selected_asset_type=page`，列表出现该主页。
- **`CONFIRMED_ABSENT_IN_CAPTURE`**：通过 2FA 之后那次 mutation 的响应体本身没录到（验证码在浏览器里由操作员手填，请求在监听挂上前已发完）。因此「自动获批」的**具体字段名**目前只有 UI 证据，没有响应体证据；待审批分支亦同。

**2FA 旁路（自动发码）：**

```
friendly: TwoStepVerificationRootQuery
doc_id:   26677319665197312
variables: {"doesRequireTwoFacData":true,"encryptedContext":"@encrypted_context@",
            "isLoginChallenges":false,"isPreAuthentication":false}
→ data.xfb_two_factor_login_default_method.method.method = "EMAIL"
   data.xfb_two_factor_login_default_method.method.method_representation = "{masked_email}"
```

```
friendly: useTwoStepVerificationSendCodeMutation
doc_id:   27297512486584094
variables: {"encryptedContext":"@encrypted_context@","challenge":"EMAIL","maskedContactPoint":"{masked_email}"}
→ {"data":{"xfb_two_step_verification_send_notification":{"is_success":true,"error_message":null}}}
```

旁路埋点：`AfadSurveyEventLogMutation` / `24651299484567412`、`useRainbowNativeSurveyDialogPlatformIntegrationPointQuery` / `29547944548227143`。

### 7.4 公共主页权限 task_id 目录（`asset_type: PAGE`）

`PROFILE_PLUS_DELEGATE_PAGE` 变体可用（页面 UI 用这套）：

| task_id | task_name | UI 标签 |
|---|---|---|
| `290727579301631` | `PROFILE_PLUS_FULL_CONTROL` | 所有事项 |
| `2565488997052663` | `PROFILE_PLUS_MANAGE` | 全部（敏感操作除外） |
| `461340961883703` | `PROFILE_PLUS_FACEBOOK_ACCESS` | 内容、消息、社群动态、广告、成效分析、潜在客户信息、创作者内容、创作者管理 |
| `556750461849806` | `PROFILE_PLUS_CREATE_CONTENT` | 内容 |
| `275298030109664` | `PROFILE_PLUS_MODERATE` | 社群动态 |
| `696659004201852` | `PROFILE_PLUS_MESSAGING` | 消息和通话 |
| `270956550540539` | `PROFILE_PLUS_ADVERTISE` | 广告 |
| `794616964377599` | `PROFILE_PLUS_ANALYZE` | 成效分析 |
| `997951390947110` | `PROFILE_PLUS_REVENUE` | 收入 |
| `1370797498202499` | `PROFILE_PLUS_CREATIVE_MANAGEMENT` | 创作者内容 |
| `967977242754531` | `PROFILE_PLUS_CREATOR_MANAGEMENT` | 创作者管理 |

`LEGACY_PAGE` 变体是另一套（`MANAGE`/`CREATE_CONTENT`/`MODERATE`/`MESSAGING`/`ADVERTISE`=`2012064802375865`/`ANALYZE`=`1664540536918255` 等）。`PROFILE_PLUS_ADVERTISE` 的 `soft_implied_task_ids` 含 `794616964377599`，所以勾「广告」会顺带带上「成效分析」。

### 7.5 本轮清理与复核

- 抓包只走会话内 stdout，没有落任何 `.har` / CDP 转储文件；一次性探针脚本已删。
- 未触碰测试主页以外的任何 BM 或资产。
- 验证码一次性使用、未落盘、未写入任何文件。

**最终确认：原始 HAR 已删除（本轮未生成任何 HAR 或转储文件），全文零真实 ID 与凭证残留。**
