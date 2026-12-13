# FBSPIDER 3.4 深度逆向与接口契约说明书

> 目标：把 `fbspider-3.4` 扩展 + `fbspider.com` 远端前端打包成一个**可直接复用**的底层接口契约库，
> 并针对 `d:\项目\meta资产管理` Stage 3 真机的两个 code 10 卡点给出可落地的修正。
>
> 证据基线（本次实拆）：
> - 本地：`fbspider-3.4\fbspider-3.4\{background.js, content\*.js, inject\material-hook.js}`（全部单行压缩）
> - 远端：`https://fbspider.com/_fbspider-web/20261127-manual-invoice-f9ac1ab/assets/*`（构建号 `20261127-manual-invoice`，入口 `index.d1ca5a22.js`，共 108 个 chunk）
> - 反混淆产物：`_rea/pretty/*.pretty.js`（本地）、`_rea/web/pretty/*.pretty.js`（远端）
> - 文中 `background.pretty.js:NNNN` 指反混淆后的行号，可用 `_rea/beautify.mjs` 复现。

---

## 0. 一句话结论

1. **fbspider 的写操作全部走 `fbspider.com → EXECUTE_SCRIPT → content-main.js → background.executeScript → prepareFacebookRequest()`**，扩展本身只是「凭证注水器 + CORS/Origin 伪造器 + 计费闸门」。所有 `doc_id` 真正的请求体在远端 bundle 里，本地扩展只保留一份**分类字典**用于计费。
2. **像素跨 BM 分享不是 Graph 的 `/{pixel}/agencies`，而是 BizKit GraphQL**：`doc_id=27839253259098711`，`variables.assetID` 必须是**数据集资产 ID（OBJ1）而不是像素 P1**。
3. **B 端「待接收邀请」不是 `/{bmId}/received_requests`，而是 `b-graph.facebook.com/graphql` + `doc_id=6857625997606127`**，凭证是 **EAAB 放在 body**，不是 EAAG。
4. 本地 3.4 里 `SharePixel` / `businesspixelUrl` / `getPixelListBatch` 已经是**死代码/遗留字典**（无 handler），像素分享已完全迁到 `EXECUTE_SCRIPT`。这是「演进关系」的确切答案。

---

# 第一部分 双层混合架构与消息总线

## 1.1 三层结构

| 层 | 实体 | 职责 | 入口锚点 |
|---|---|---|---|
| L1 页面层 | `https://fbspider.com/*`（Vue3 SPA） | 组装 `{url, options}`（含 `@EAAB@`/`@fb_dtsg@`/`@lsd@`/`@jazoest@` 占位符）、`doc_id`、`variables` | `index.d1ca5a22.js` → `qt(window,{type:"EXECUTE_SCRIPT",...})`（`index.d1ca5a22.pretty.js:13571`） |
| L2 桥接层 | `content/content-main.js`（仅 `https://fbspider.com/*`，`document_idle`） | `window.postMessage` → `chrome.runtime.sendMessage`，并把 `message` 回投 `event.data.uniqueRequestId` | `content-main.pretty.js:303-309` |
| L3 后台层 | `background.js`（MV3 service worker, type: module） | 凭证解析/替换、DNR 头伪造、密码加密、计费闸门、Cookie 读取、响应解析 | `background.pretty.js:6222`（`executeScript` 分支） |

`manifest.json` 只注册了 5 个 content script；**`content/content-right-tools.js` 未在 manifest 注册**（`background.js` 里也搜不到 `chrome.scripting` / 动态注入），属 3.4 遗留文件，逆向时可只作参考。

## 1.2 `EXECUTE_SCRIPT` 消息协议（L2→L3 唯一契约）

`content-main.pretty.js:303`：

```js
{ type:"EXECUTE_SCRIPT",
  uniqueRequestId:"<ts>_<rand>",        // 回包窗口的 message.type
  responseType:"json"|"text",
  data:{
    url, options,                        // 必填；options 里可含 @占位符
    facebookPasswordEncryption:{version:5,password:"<明文>"},  // 触发 ProfilePlus 重验加密
    facebookAppPassword:"<明文>",         // developers.facebook.com APP 创建二次确认
    facebookAppOperationId:"fbapp_xxx",   // 可取消句柄
    bmBilling:{...}, bmBillingTarget:{...}// 计费票据
  },
  requestLogContext:{business_module,business_action,action_id,trigger_type,uid}
}
```

后台回包：`chrome.runtime.sendMessage` 的 `sendResponse(result)`，最终形态固定为

```json
{ "success": true, "data": <解析后的 JSON 或 raw text> }
{ "success": false, "code": "FBSPIDER_*", "error": "...", "submitted": false, "data": {...} }
```

L2 会把整个 response 以 `{type: uniqueRequestId, message: response}` 回投页面（`content-main.pretty.js:306-309`）。
**超时**：`requestBackground(..., 45e3)`（`content-main.pretty.js:157`）；页面侧 `H=20000ms`（`index.d1ca5a22.pretty.js:13601`），后台内部请求超时 12s（`background.pretty.js:6236`）。

## 1.3 其它桥消息（L2 支持的全集）

| `event.data.type` | 转发 action | 备注 |
|---|---|---|
| `EXECUTE_SCRIPT` | `executeScript` | 主通道 |
| `EXECUTE_COOKIE` | `executeCookie` | 只回 `chrome.cookies.getAll({url})`，不返回 httpOnly 之外的语义 |
| `fbspiderAuthTokenUpdated` | `setAuthToken` | `Bearer xxx`，写 `auth_token`，TTL 45min |
| `callRefreshTokenMethod` | `getEAAI` | 强制/校验式刷新；回调 `contentRefreshTokenReply` |
| `callBusinessJoinTokenMethod` | `getBusinessJoinToken` | 回调 `contentBusinessJoinTokenReply` |
| `callGetVersionMethod` | —（L2 本地答） | 回 `bm_billing_protocol:1 / creation:2 / invitation:3` 与扩展 id、UA |
| `callHiddeScriptMethod` | `getHidde` | 隐藏管理员，回 `contentHiddeReply`，并写 `localStorage.hiddeuserData` |
| `callDeleteHiddeAdminMethod` | `deleteHiddeAdmin` | |
| `callGetBmuserListMethod` / `callGetaduserListMethod` | `getBmuserList` / `getaduserList` | |
| `callPurchaseScriptMethod` | `getPurchaseList` | |
| `callSharePixelScriptMethod` | **`SharePixel`（后台已无 handler，见 §3.1）** | 回 `contentgetSharePixelListReply` |
| `callRemovePixelAdcount/AcountScriptMethod` | `RemovePixelAdaccount/Partner/People` | |
| `callgetTargetsScriptMethod` / `callgetPostInfoScriptMethod` | `getTargets` / `getPostInfo` | |
| `callPixelUserScriptMethod` | `getPixelUser` | |
| `callgetPageInfoScriptMethod` | `getPageInfo` | |
| `getSourceCode` | `getSourceCode` | 注意 L2 未透传 `url` |
| `CANCEL_FACEBOOK_APP_CREATION` | `cancelFacebookAppCreation` | |
| `clearPostConfigCache` | `clearPostConfigCache` | |

## 1.4 后台 action 全表（`background.pretty.js:5810-6420`）

`getData, getHidde, setAuthToken, getBusinessJoinToken, getEAAI, getSiteOrigin, openLink, deleteHiddeAdmin, getBmuserList, getCurrency, getaduserList, getPurchaseList, RemovePixelAdaccount, RemovePixelPartner, RemovePixelPeople, getTargets, getTargetsSearch, getCurrentRate, getCurrencyFlag, getPostInfo, getNewLimit, getPixelUser, getPageInfo, getSourceCode, clearPostConfigCache, executeScript, executeCookie, updateAdAccountName, download_media, diagnoseFacebookWebSession, getPopupNotice, getVersion, fbRequestLogContext/Health, cancelFacebookAppCreation`

未命中任何分支 → `sendResponse({success:false,error:"Unsupported application origin"})`（`background.pretty.js:6419`）。
**`SharePixel` 就在这一类里**——L2 发得出去，L3 无人接。

---

# 第二部分 基础鉴权层（EAAI / EAAB / EAAG / fb_dtsg / lsd / jazoest）

## 2.1 四种凭证的来源与校验

| 凭证 | 获取入口（源码） | 算法/正则锚点 | TTL | 校验 |
|---|---|---|---|---|
| **EAAI**（网页 user token） | `fetchDataAndResponseEaai()` `background.pretty.js:987` | `GET https://www.facebook.com/ajax/bootloader-endpoint/?modules=AdsCanvasComposerDialog.react&__a=1`（即 `fbconfig.redict`），从 HTML 里 `/"access_token":"([^"]+)"/` | 43200min，另有 `livestatus` 10min | `isUsableFacebookToken`: 以 `EAA` 开头且长度 ≥ 20（`background.pretty.js:4523`） |
| **EAAB**（广告管理工具 token） | `CommonMethods.getEAABToken()` `background.pretty.js:1506` → 模块 586 `readAdsManagerToken()` `background.pretty.js:2053` | GET `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=`，`credentials:"include"`，最多跟随 3 跳；token 提取顺序：①`"__accessToken"/"accessToken"/"access_token": "EAA…"` ②任意 `'EAAB[A-Za-z0-9]{16,4092}'` | 30min（key `_getEAABToken`） | `isAdsManagerToken`: `/^EAAB[A-Za-z0-9]{16,4092}$/`（`background.pretty.js:1997`）；并绑定 `c_user` owner，切换账号即失效（`owner_changed`） |
| **EAAG**（企业设置 token） | `CommonMethods.getEAAGToken()` `background.pretty.js:1568` | GET `https://business.facebook.com/settings/?business_id={bm}&global_scope_id={bm}` → `/"accessToken":"(.*?)","context"/` | 20min（`_getEAAGToken`） | 仅非空检查；**3.4 内部几乎不用它做写操作**（见 §5 结论） |
| **fb_dtsg / lsd** | `Module 159 extractFacebookDTSG/LSD` `background.pretty.js:1975` | 多级兜底：`["DTSGInitData","DTSGInitialData"]` 模块记录 → `<input name=fb_dtsg>` → `"fb_dtsg":"..."`；模板 3 轮 JSON 反转义 | `fb_dtsg` 1440min、`lsd` 1440min | 字符集 `/^[A-Za-z0-9._:/+=-]+$/`、长度 ≤4096 |
| **jazoest** | `buildFacebookJazoest(fb_dtsg)` `background.pretty.js:1979` | `"2" + Σ charCode(fb_dtsg)` | 跟随 fb_dtsg | — |
| **fb_dtsg_ag**（异步 Graph token） | `fetchDataAndResponseEaai` | `/"async_get_token":"(.*?)"/` | 1440min | 仅用于 `offsite_signals/stats` |

`EAAB` 的错误对象：`createAdsManagerTokenError(reason)` 带 `reason ∈ {login_required, checkpoint_required, consent_required, token_missing, redirect_blocked, http_error, network_error, timeout, aborted, owner_changed}` 与 `code=FBSPIDER_FACEBOOK_AUTH_REQUIRED, tokenKey="EAAB"`（`background.pretty.js:1990-1995`）。这组 reason 是我们做失败分类时最该照抄的枚举。

## 2.2 `__usid / __hs / __rev / __s / __dyn / __csr / __spin_r / __spin_b / __spin_t` 的来源

三个来源，缺一不可：

1. **DNR 调试回填**：`chrome.declarativeNetRequest.onRuleMatchedDebug` 监听 `ajax/bootloader-endpoint/?modules=…`、`facebook.com/ajax/`、`facebook.com/settings`，把 URL 上除 `fb_dtsg` 外的所有 query 全量写入 storage（`background.pretty.js:5729-5734`）。
2. **`fetchDataAndResponseEaai` 落盘**：`sessionId`、`account_id`。
3. **`getHack` 式兜底**：`CommonMethods.getFormattedDsl()` 返回一整套 `doc_id:6401661393282937` 的 DSL 底包（`background.pretty.js:1782`）。

远端 bundle 把这些统一封成基座 `Se`（`index.d1ca5a22.pretty.js:24551`，与本地 `_t`（`:22536`）、`W`（`:15923`）完全同构）：

```json
{ "__aaid":0, "__usid":"@__usid@", "__a":1, "__req":"h", "__hs":"@__hs@", "dpr":2,
  "__ccg":"EXCELLENT", "__rev":"@__rev@", "__s":"@__s@", "__hsi":"@__hsi@", "__dyn":"@__dyn@",
  "__csr":"@__csr@", "__comet_req":1, "fb_dtsg":"@fb_dtsg@", "jazoest":"@jazoest@", "lsd":"@lsd@",
  "__spin_r":"@__spin_r@", "__spin_b":"@__spin_b@", "__spin_t":"@__spin_t@", "server_timestamps":true }
```

> 直接结论：任何 BizKit GraphQL 写请求**必须**带齐这套 `__*` + `fb_dtsg/jazoest/lsd`，否则 100% 命中 `code 1357001/1357031` 或空 200。

## 2.3 占位符解析器（本地侧 `prepareFacebookRequest`）

`background.pretty.js:4891-4996`，两条路径：

**A. 普通路径**（`background.pretty.js:4901-4939`）
- `url` 里 `@key@` → `readCachedValue(key)`
- `Content-Type: application/x-www-form-urlencoded` 且 `body` 存在时：拆 `&`、`decodeURIComponent`、只在含 `@` 的值上替换、再 `encodeURIComponent` 拼回
- 否则 `JSON.parse(body)`，逐 key 替换；值是 JSON 字符串的还会先解析再替换嵌套 key

**B. 会话注水路**（仅当 `body` 非空 **且** 命中 `isForm` 或 URL 需要会话参数时才进入重逻辑，`:4940-4996`）
- 强制补齐 `SESSION_KEYS = {fb_dtsg, jazoest, lsd}` 三个表单字段（值 `@fb_dtsg@` 等）
- 从 `__user`/`av` 推导 `expectedActorId`，与 `chrome.cookies.get(c_user)` 比对；再用 `readPageSession(url,{expectedActorId})` 拉一次页面刷新 `fb_dtsg/lsd`，不一致直接抛 `FBSPIDER_FACEBOOK_WEB_SESSION_REQUIRED`
- `jazoest` 永远由 `fb_dtsg` 现算，**不信页面给的**
- 最后强制 `headers["x-fb-lsd"] = lsd`（先删同名再 push，`:4992-4993`）
- `assertPreparedFacebookActor()` 发请求前再校一次 `c_user`（`:4996`）

```text
替换优先级：SESSION_KEYS → session[fb_dtsg|jazoest|lsd]
            其它 key          → chrome.storage 里的缓存值（token/EAAB/__usid/…）
            无法解析          → 字符串 "undefined" 注入（这是个坑，见 §7.5）
```

## 2.4 Token 解析器（`Module 163 resolveTemplateValue`）

`background.pretty.js:4544`：

| key | 行为 |
|---|---|
| `EAAB` | `getEAABToken()`，不可用 → `FBSPIDER_FACEBOOK_AUTH_REQUIRED(tokenKey=EAAB)` |
| `token` / `EAAI` | 先读缓存 `token`，再 `refreshEAAIToken()` 强刷 |
| 其它 | 直读缓存 |

## 2.5 DNR 动态规则（12 条）

`syncDeclarativeRules()` `background.pretty.js:5756`，`onInstalled`/`onStartup` 各跑一次：

| id | 作用 | condition |
|---|---|---|
| 1000–1008 | `modifyHeaders` 设 `Origin`/`Referer`=`该域名自身`、`Sec-Fetch-Site: none`（`graph.facebook.com`→`@www`+`same-site`；`adsmanager-graph`→`@adsmanager`+`same-site`；`api.fbspider.com` 只设 `same-site`） | `initiatorDomains:[扩展id]`, `urlFilter:"<origin>/*"`, resourceTypes 含 `main_frame/sub_frame/xmlhttprequest` |
| 1009 | `allow` 放行 `https://api.fbspider.com/*` xhr | — |
| 1010 | fbcdn 请求 `Referer: https://www.facebook.com/ads/library/`（素材下载用） | `regexFilter:^https?://([a-z0-9-]+\.)*fbcdn\.net/.*`，含 `media/image` |
| 1011 | `developers.facebook.com/apps/async/create` POST 强制 `Origin/Referer=www.facebook.com`、`Sec-Fetch-Site: none` | `requestMethods:["post"]` |

**这就是「第一方 Cookie + CORS 通过」的根因**：扩展自己在 `chrome-extension://` initiator 下发请求，靠 DNR 改 Origin/Referer/Sec-Fetch-Site 骗过 Facebook 的 CSRF/同源校验。我们用 Node/服务端复刻时必须显式带 `Origin/Referer/Sec-Fetch-Site: same-site`，并 `credentials:include`。

## 2.6 Facebook 密码重验加密流水线（V5）

### 2.6.1 公钥抓取 `fetchFacebookPasswordEncryptionKey()`

`background.pretty.js:4665`

```text
GET https://www.facebook.com/login/   (credentials:"omit", redirect:"follow", accept:text/html)
超时 5000ms
锚点1: "caa_password_encryption_data"
锚点2: "credential_manager_login_submit"
每个锚点向后取 1600 字符窗口，正则:
   "key_id"\s*:\s*(\d+)                → keyId  (0..255 整数)
   "public_key"\s*:\s*"([0-9a-fA-F]+)" → publicKey (必须 /^[0-9a-f]{64}$/)
```

### 2.6.2 加密 `encryptFacebookPassword()` → `#PWD_BROWSER:5:<ts>:<base64>`

`background.pretty.js:4704`，算法逐字节：

```text
1) AES-256-GCM 随机密钥（WebCrypto generateKey）
2) password 明文 → AES-GCM 加密，iv = 12 字节全 0，additionalData = ASCII(timestamp秒)，tag = 128bit
3) NaCl box.seal(rawAesKey32, publicKey32)  →  sealedAesKey
   nonce = blake2b(epk || pk, 24)，密文 = epk(32) || box(...)，长度必须 = 32 + 48 = 80
4) envelope = [0x01, keyId, len&0xFF, len>>8, sealedAesKey(80), tag(16), ciphertext]
5) 返回值 = "#PWD_BROWSER" + ":" + 5 + ":" + timestamp + ":" + base64(envelope)
```

`keyId` 是单字节，所以 `0..255`。

### 2.6.3 哨兵替换的硬校验（这就是「拦截器」）

`background.pretty.js:6294-6321`，触发条件是 `body` 里出现 `__FBSPIDER_FACEBOOK_PASSWORD_V5__`：

| 校验项 | 期望值 |
|---|---|
| URL | `https://www.facebook.com/api/graphql/`，path 精确 `/api/graphql/` |
| Content-Type | `application/x-www-form-urlencoded` |
| `fb_api_req_friendly_name` | `ProfilePlusMarkReauthedMutation` |
| `doc_id` | `24066063156313418` |
| `__crn` | `comet.genericcometdonotuse.CometProfilePlusProfessionalDashboardAdminPermissionsRoute` |
| 哨兵出现次数 | 全 body 1 次、`variables` 1 次 |
| `variables.input.client_mutation_id` | `"1"` |
| `variables.input.actor_id` | `^\d+$`，且 `== form.av == form.__user` |
| `variables.input.password.sensitive_string_value` | 恰好等于哨兵 |

通过后：`passwordField.sensitive_string_value = encryptFacebookPassword({...key, password, timestamp})`，`form.set("variables", JSON.stringify(variables))`。

### 2.6.4 远端模板（对照）

`index.d1ca5a22.pretty.js:15903 Ef()`：

```js
{ av:<uid>, __aaid:0, __user:<uid>, __a:1, __req:"h", __hs, dpr:2, __ccg:"EXCELLENT",
  __rev, __s, __hsi, __dyn, __csr:"", __comet_req:1, fb_dtsg, jazoest, lsd,
  __spin_r, __spin_b, __spin_t,
  __crn:"comet.genericcometdonotuse.CometProfilePlusProfessionalDashboardAdminPermissionsRoute",
  fb_api_caller_class:"RelayModern",
  fb_api_req_friendly_name:"ProfilePlusMarkReauthedMutation",
  variables:{"input":{"password":{"sensitive_string_value":"__FBSPIDER_FACEBOOK_PASSWORD_V5__"},
                       "actor_id":"<uid>","client_mutation_id":"1"}},
  server_timestamps:true, doc_id:"24066063156313418" }
```

且该请求对象带 `facebookPasswordEncryption:{version:5,password:"<明文>"}` —— 明文由页面交给扩展，扩展负责加密并清零引用（`background.pretty.js:6396 delete message.facebookAppPassword` 同理）。

---

# 第三部分 模块 1：像素（Pixel）

## 3.1 `CommonMethods.fbconfig` 全量解密（算法：`atob → reverse → 剥尾 "fbspider"`）

`background.pretty.js:651`，`decodeData` 在 `:982`。24 个键全部解出：

| key | 解密结果 |
|---|---|
| `redict` | `https://www.facebook.com/ajax/bootloader-endpoint/?modules=AdsCanvasComposerDialog.react&__a=1` |
| `pageTokenUrl` | `https://adsmanager-graph.facebook.com/v18.0/me/accounts?fields=access_token,name,id&limit=500&access_token=` |
| `myBusinessUrl` | `https://adsmanager-graph.facebook.com/v16.0/me/businesses?limit=5000&suppress_http_code=1&locale=en_US&access_token=` |
| `getBmuserListUrl` | `https://adsmanager-graph.facebook.com/v16.0/me/businesses?fields=partner_relationships.limit(100){id},created_by,is_disabled_for_integrity_reasons,can_use_extended_credit,name,id,verification_status,business_users,sharing_eligibility_status,created_time,permitted_roles,+can_add_or_create_page&limit=700&summary=1&access_token=_token_&suppress_http_code=1&locale=en_US` |
| `businessAdaccountUrl` | `https://adsmanager-graph.facebook.com/v16.0/_itemid_?fields=owned_ad_accounts.limit(5000),+client_ad_accounts.limit(5000)&…&access_token=` |
| `adlistUrl` | `https://adsmanager-graph.facebook.com/v16.0/me/adaccounts?limit=1000&fields=business,name,account_id,account_status,owner_business,agencies,userpermissions.limit(500),users.limit(500),owner,created_time,business_country_code&summary=1&suppress_http_code=1&locale=en_US&access_token=` |
| `adIdlistUrl` | `https://adsmanager-graph.facebook.com/v16.0/me/adaccounts?fields=id,account_id,agencies,users{role,id}&limit=5000&…&access_token=` |
| `adAccountRoleUrl` | `https://adsmanager-graph.facebook.com/v16.0/act__messageid_?fields=users{name,is_active,role},name,account_id,account_status&access_token=` |
| `aduserDataurl` / `aduserDataurlT` | `…/act__messageid_?fields=account_currency_ratio_to_usd,funding_source_details,owner,business,users{…},next_bill_date,currency,adspaymentcycle{threshold_amount},adtrust_dsl,…insights.date_preset(maximum){spend}&access_token=`（T 版少 `account_currency_ratio_to_usd,funding_source_details`） |
| `getCurrency` | `…/act__messageid_?fields=currency,account_currency_ratio_to_usd&access_token=` |
| `aduserListBatch` / `getDataBatch` / `getPixelListBatch` | `https://adsmanager-graph.facebook.com/v16.0?suppress_http_code=1&locale=en_US&access_token=`（batch 端点；`getPixelListBatch` **无引用**） |
| `businesspixelUrl` | `https://adsmanager-graph.facebook.com/v16.0/me/businesses?fields=owner,id,+owned_pixels.limit(1){id,name,status}&limit=100&suppress_http_code=1&locale=en_US&access_token=`（**无引用，遗留**） |
| `SharePixelUrl` | `https://adsmanager-graph.facebook.com/v16.0/_pixel_/shared_accounts?method=POST&business=_pixel1_&account_id=_accountid_&access_token=_eaab_&suppress_http_code=1&locale=en_US`（**本地无引用；远端以 `sharePixel()` 形式存在，见 §3.6**） |
| `removePixelUrl` | `https://business.facebook.com/business/objects/remove/connections/?business_id=_businessid_&from_id=_pixelid_&from_asset_type=events-dataset-new&to_id=_accountid_&to_asset_type=_assettype_&fb_dtsg=_fbdtsg_&__a=1` |
| `getPurchaseListUrl` | `https://business.facebook.com/offsite_signals/stats/?start_time=_seconds28DaysAgo_&end_time=_currentSeconds_&query_type=PER_EVENT_TOTALS_WITH_RECEIVED_DATA&data_source_id=_pixel_&fb_dtsg_ag=_fb_dtsg_ag_&__a=1` |
| `bmtypeurl` | `https://business.facebook.com/business/adaccount/limits/?business_id=` |
| `bmrestricturl` | `https://www.facebook.com/api/graphql/` |
| `getSuperTargets` | `https://adsmanager-graph.facebook.com/v16.0/act__adaccount_/targetingbrowse?…&method=get&…` |
| `deleteHiddeAdminUrl` | `https://adsmanager-graph.facebook.com/v16.0/act__account_id_/users/_user_id_?method=DELETE&suppress_http_code=1&locale=en_US&access_token=` |
| `accoutsetting` | `https://adsmanager.facebook.com/ads/manager/account_settings/information/?act=` |
| `adsmanagerurl` | `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=` |

> **判定**：`businesspixelUrl`、`getPixelListBatch`、`SharePixelUrl` 在 3.4 **只有字典条目、零调用点**（全文搜索仅命中 `:652` 这一行）。像素列表与分享早已迁到远端 bundle。所以「解密并分析其调用链」这一项的答案是：**这条链在本地已经断了**，真实链在 §3.2 / §3.4。

## 3.2 像素列表与权限/归属读取（真实现状）

### 3.2.1 本地：`getPixelUser(pixelId, bm)`

`background.pretty.js:1788` —— 先 `await getEAABToken()`，再**串行**三发：

```http
GET https://adsmanager-graph.facebook.com/v16.0/{pixelId}
    ?fields=assigned_users.limit(100).business({bm}){account_id,name}
    &access_token={EAAB}&suppress_http_code=1&locale=en_US

GET ...?fields=assigned_partners.limit(100).business({bm}){account_id,name}&...
GET ...?fields=permissible_ad_accounts.limit(100).business({bm}){account_id,name}&...
```

逐字实现：`:1800` `:1803` `:1806`。

**为什么它不调 `/{pixelId}/agencies`？三个原因，全部可证：**

1. **`agencies` 是 BM 级边，不是像素级边**。扩展里唯一出现 `agencies` 的地方是**广告账户**字段：`adlistUrl`/`adIdlistUrl`（`:652` 解密结果）。像素对象上根本没有 `agencies` 边 → 请求必然回 `code 10 (Application does not have permission)` 或 `code 100 未知字段`。你们 Stage 3 的第二跳 `/{pixelId}/agencies` 撞的就是这个。
2. **`.business({bm})` 作用域才是关键**。不加这个修饰符，`assigned_partners` 在「分享已存在但当前 token 不是 owner」时会**返回空 `data: []` 而不是边**，于是「首跳空边被省略」——这正是你们观察到的现象。加了 `.business(bm)` 才会按该 BM 视角回填。
3. **读权限只需要 EAAB**。EAAB 是 adsmanager 域的 `ads_management` 级 token，读 `assigned_*` 足够；发起分享需要 BizKit 的 `fb_dtsg` 会话（§3.4），跟 token 无关。

### 3.2.2 硬限制（要抄就抄全）

- `.limit(100)`，**不跟随 `paging.next`**，超过 100 条静默截断（对比远端的 `wc()` 会翻页到 50 页，见 §3.6）。
- 三次调用串行，每次内部 `getEAABToken()` 命中 30min 缓存，不会重复打。
- 返回 `{success:true,data:[usersJson, partnersJson, adaccountsJson]}`，**结构里没有归一化**，错误以单条 JSON 的 `{error:{...}}` 形式混在数组里。

### 3.2.3 远端：真正的像素资产枚举

`index.d1ca5a22.pretty.js:24801 NewGetPixelList()` =
`getBusinessList()` → 对每个 BM `getBmUser(bmId)` → `fetchPixelsByBm(bmId, bmName, users, allBmIds)`。

单 BM 的资产读取走 **BizKit 资产表**，不是 Graph：

```http
POST https://business.facebook.com/api/graphql/?_callFlowletID=0&_triggerFlowletID=66748
Content-Type: application/x-www-form-urlencoded

av={uid}&__user={uid}&__bid={bmId}&fb_api_caller_class=RelayModern
&fb_api_req_friendly_name=BizKitSettingsBusinessAssetsListPaginationQuery
&variables={"assetFilters":null,"assetTypes":["EVENTS_DATASET_NEW"],"businessID":"{bmId}",
            "count":100,"cursor":"","globalFilters":null,"orderBy":null,"searchTerm":"",
            "shouldCountAdmin":false,"id":"{bmId}"}
&doc_id=24040566188906095
```
（`index.d1ca5a22.pretty.js:24433 LP()`；`assetFilters` 也可以是 `{ad_account_statuses:[...]}` 或 `{whatsapp_business_account_statuses:[...]}`）

响应路径：`data.data.business.connected_objects.edges[]`
每条取 `edges[].nameColumn.bizkit_settings_render_strategy_no_business_id.business_object`
→ `.business_object_id`（**= OBJ1**）、`.business_object_name`、`.business_asset_type`、`.owning_business.id`、`.requires_acceptance`/`.sharing_status`。
过滤：`business_asset_type !== "EVENTS_DATASET_NEW"` 或 `__typename === "AdsPixel"` 或 `owning_business.id !== 本 BM` → 丢弃（`:24501`）。

> 也就是说：**同一个像素在 BM 设置里有两条身份**——
> `P1` = Graph 的 `AdsPixel.id`（纯数字，广告账户里填的那个）
> `OBJ1` = `OffsiteSignalContainerBusinessObject.id` / `business_object_id`（BM 资产表里的数据集资产 ID）
> 二者**不等**，且 BizKit 写操作只认 OBJ1。

## 3.3 `P1 → OBJ1` 转换（三选一，按可靠性排序）

### ① 单点反向确认（最快，推荐做兜底）
`BizKitSettingsAssetToAssetConnectionListContainerQuery`，`doc_id=28567553616195545`（远端 `EP()` `:24188`）：

```json
variables: { "businessID":"{bmId}", "fromAssetID":"{P1}", "toAssetType":"AD_ACCOUNT", "searchTerm":null }
```
响应 `data.data.fromAsset`：
- `.assetType === "PIXEL"` → 这是像素节点，**没有** OBJ1，需走 ② 或 ③
- `.assetType === "EVENTS_DATASET_NEW"` → `.assetID || .id` 即 OBJ1
- 校验：`.assetID === P1` 或 `.id === P1`，否则报「数据集资产节点与所选 ID 不一致」

（`:24205 $P()`）

### ② 搜索 + 状态横幅二次确认（远端分享前的标准动作）
`index.d1ca5a22.pretty.js:24230-24267`：

```text
Step1  分页 BizKitSettingsBusinessAssetsListPaginationQuery(24040566188906095)
       assetTypes:["EVENTS_DATASET_NEW","PIXEL"], count:10, searchTerm:{P1}, id:{bmId}
       收集所有 business_asset_type==="EVENTS_DATASET_NEW" 的 business_object_id → 候选集 {OBJ}
Step2  对每个候选:
       BizKitSettingsAssetStatusBannerQuery  doc_id=27883096114632444
       variables:{ "assetID":"{OBJ}", "businessID":"{bmId}" }
       → data.business_object_rendered_in_ui
       必须 __typename === "OffsiteSignalContainerBusinessObject"
       必须 id === {OBJ}
       必须 primary_container_id === {P1}     ← 这一条才是「P1↔OBJ1」的证明
Step3  结果集大小必须 == 1，否则抛「所选像素对应多个数据集资产，已停止补连接」
```

### ③ 按名称匹配（弱，不推荐）
`BusinessToolsAssignAssetsToPartnersAssetListContainerQuery`（`doc_id=8487572748017556`）返回
`data.data.business.connected_objects.edges[].node.business_object_name`，
用名称相等去拿 `business_object_id`（`:24830`）。名称可重复，只适合人工确认。

## 3.4 像素跨 BM 分享（A 端授权给 B 端）——**核心契约**

### 3.4.1 演进关系（回答"SharePixel 与 EXECUTE_SCRIPT 的关系"）

| 版本行为 | 证据 |
|---|---|
| 3.4 之前：页面 `postMessage({type:"callSharePixelScriptMethod",pixel,data})` → L2 转发 `action:"SharePixel"` → 后台用 `SharePixelUrl`（`/v16.0/{pixel}/shared_accounts?business=&account_id=`）**共享给广告账户** | `content-main.pretty.js:249`；`fbconfig.SharePixelUrl` 仍在字典里 |
| 3.4：`SharePixel` 分支被删除，后台无 handler（落到 "Unsupported application origin"）；像素分享改为页面直接 `EXECUTE_SCRIPT` 打 **BizKit `add_partner`** | 全文搜索 `"SharePixel"` 仅命中 L2；后台 action 表无此项 |
| 结果 | L2 的 `callSharePixelScriptMethod` 成为**永远失败的死分支**（Chrome `message port closed` / `Unsupported application origin`） |

### 3.4.2 `BizKitSettingsAddPartnerToAssetMutation`（`doc_id=27839253259098711`）

请求模板（`index.d1ca5a22.pretty.js:24443 DP()` + `:24850`）：

```http
POST https://business.facebook.com/api/graphql/?_callFlowletID=56651&_triggerFlowletID=56646
Content-Type: application/x-www-form-urlencoded
credentials: include
```

Form 字段（顺序即实际拼装顺序：`Se` 基座在前，业务字段在后）：

| 字段 | 值 | 说明 |
|---|---|---|
| `__aaid` | `0` | |
| `__usid` `__hs` `__rev` `__s` `__hsi` `__dyn` `__csr` `__spin_r` `__spin_b` `__spin_t` | `@…@` 占位 | 见 §2.2 |
| `__a` | `1` | |
| `__req` | `h` | |
| `dpr` | `2` | |
| `__ccg` | `EXCELLENT` | |
| `__comet_req` | `1` | |
| `fb_dtsg` `jazoest` `lsd` | `@fb_dtsg@` `@jazoest@` `@lsd@` | 扩展现算 jazoest |
| `server_timestamps` | `true` | |
| `av` / `__user` | `{uid}` | 操作者 FB uid |
| `__bid` | `{bmId}` | **发起方 BM** |
| `fb_api_caller_class` | `RelayModern` | |
| `fb_api_req_friendly_name` | `BizKitSettingsAddPartnerToAssetMutation` | |
| `variables` | 见下 | **JSON 字符串** |
| `doc_id` | `27839253259098711` | |

```json
{
  "businessID": "{发起方 BM ID}",
  "assetID":    "{OBJ1 数据集资产 ID}",          // ← 不是 P1！
  "surfaceParams": {
    "entry_point": "BIZWEB_SETTINGS_ASSETS_VIEW_DETAILS_HEADER",
    "flow_source": "BIZ_WEB",
    "tab": "EVENTS_DATASET_AND_PIXEL"
  },
  "toBusinessID": "{接收方/合作方 BM ID}",
  "taskIDs": ["187605565181235","430026361371672","858333324749217","213091122906638"],
  "shouldFetchPartnerName": false,
  "qplJoinID": null
}
```

**`taskIDs` 就是"默认投放权限"的真身**（`index.d1ca5a22.pretty.js:24418 Lm`，硬编码 4 个）：

| taskID | 语义（按 Meta BizKit 资产权限位） |
|---|---|
| `187605565181235` | 查看/分析（View / Analyze 数据集） |
| `430026361371672` | 管理/编辑数据集 |
| `858333324749217` | 广告投放（Advertise / 关联广告账户） |
| `213091122906638` | 完全控制 / 管理权限 |

> **全给 = 默认投放权限全集**。`DP()` 还强制：`taskIDs` 必须是这 4 个的子集且非空，否则 `TypeError("无效的数据集授权权限")`（`:24450`）。
> **没有** `permitted_tasks` 字段，**也没有** `assetPermissionAccessType` —— 那是 Graph `assigned_users` 的 `tasks` 与老接口的写法，BizKit 用 `taskIDs`。你们 config 里的 `permitted_tasks:["ADVERTISE","ANALYZE"]` 在这条链上是错的。

前置校验（同 `DP()`）：
- `businessID` 与 `toBusinessID` 必须都是 `^[1-9]\d*$` 且**不相等**
- `assetID` 必须 `^[1-9]\d*$`（`yt()` `:24419`）

响应判定：`data.data.business_settings_add_partner_to_asset_connection.results[]`
（`Uz()` `:24511` 取 `results`，对 `result_type`/`FAILURE` 做判定；远端还并行做了名回读）。

### 3.4.3 分享给"合作方 BM"的另外两条入口（新旧并存）

| 用途 | 端点 | doc_id | variables / body |
|---|---|---|---|
| 批量把数据集分享给资产（新） | `POST business.facebook.com/api/graphql/?_callFlowletID=12886&_triggerFlowletID=12883` | `6766079193404375` (`BizKitSettingsBulkAddAssetToAssetConnectionMutation`) | `{"businessID","fromAssetID":"{OBJ1}","toAssetIDs":"{目标资产ID或数组}","connectedAssetTypes":["AD_ACCOUNT","BUSINESS_RESOURCE_GROUP"]}`，另带 `__crn:"comet.bizweb.BusinessCometBizSuiteSettingsEventsDatasetRoute"`（`:24951`） |
| 旧式 add/connections（`from_asset_type=pixel`） | `POST business.facebook.com/business/objects/add/connections/?business_id=&from_id={P1}&from_asset_type=pixel&to_id=&to_asset_type=ad-account&ads_manager_write_regions=true&_callFlowletID=0&_triggerFlowletID=6437` | 无 | `{__a:1, fb_dtsg, __bid, __user, cquick:"jsc_c_4", ctarget:"https://business.facebook.com", to_asset_type}`（`:24967 codePixelShareToBmAsset`） |
| 分享给 **BM 人员**（不是合作方） | `POST business.facebook.com/api/graphql/?_callFlowletID=21560&_triggerFlowletID=21557` | `8519783498080407` (`BusinessToolsAssignUserToAssetModalMutation`) | `{"businessID","assetID":"{OBJ1}","userIDs":["{uid}"],"taskIDs":[同上4个]}` + `__crn`（`:24976`） |

### 3.4.4 验证查询（分享前后必跑）

| 目的 | doc_id | friendly_name | variables |
|---|---|---|---|
| 资产列表容器（按类型+搜索） | `8487572748017556` | `BusinessToolsAssignAssetsToPartnersAssetListContainerQuery` | `{businessID,assetTypes:["EVENTS_DATASET_NEW"],searchTerm,assetVariantToFilter:null,orderBy:null}` |
| 合作方资产列表（分页读全量） | `24040566188906095` | `BizKitSettingsBusinessAssetsListPaginationQuery` | §3.2.3 |
| 单资产状态横幅（OBJ1 确认） | `27883096114632444` | `BizKitSettingsAssetStatusBannerQuery` | `{assetID,businessID}` |
| 合作方 BM 录入框校验 | `9794646500614064` | `BizKitSettingsAddPartnerToAssetByBusinessIDModalValidationQuery` | `{assetID,businessID,partnerBusinessID}`，`suppressErrorCodes:[3944,1752188]`（`:24874`） |
| 同上的旧/变体 | `27487406087539832` | 同名 | 同 |
| 分享协议（Sharing Agreement 弹窗） | `8425734434181768` | `BusinessToolsAssignAssetsToPartnersModalSharingAgreementQuery` | `{...}` |
| 批量分享给合作方 | `8279807805447417` | `BusinessToolsAssignAssetsToPartnersBulkAssignAssetsToPartnersMutation` | `{...}` |

## 3.5 像素分配给广告账户（B 端 / 同 BM 内）

### 3.5.1 Graph 路线（主路）

`index.d1ca5a22.pretty.js:24331`、`:24936`：

```http
POST https://graph.facebook.com/v25.0/{P1}/shared_accounts
     ?access_token=@EAAB@&format=json&pretty=0&suppress_http_code=1&transport=cors&locale=en_US
Content-Type: application/x-www-form-urlencoded

business={发起方 BM ID}&account_id={广告账户数字ID（不带 act_}）
```

> 注意：**`business` 是 BM ID，不是像素归属 BM 的包装对象**；`account_id` **去掉 `act_`**。
> 旧版本（你们 config 里的 v16.0）写法上等价，只是 host 用 `adsmanager-graph.facebook.com/v16.0`，参数**全在 query**（`?method=POST&business=&account_id=&access_token=@EAAB@`）——这是 `fbconfig.SharePixelUrl` 的形态。**两种都能用，v25 + form-body 更稳。**

### 3.5.2 执行前的幂等检查（这是 fbspider 真正值钱的部分）

`IP()` `index.d1ca5a22.pretty.js:24295` 的完整流程：

```text
0. 归一化：pixelId → a, accountAssetId → u, businessId → c（Ee()，去 act_、校验 ^[1-9]\d{0,29}$）
1. GET /v25.0/act_{u}?fields=id,account_id&access_token=@EAAB@     → 校验 d.id === d.account_id
2. h = wc(r,"act_"+m,"adspixels","",a)
      GET /v25.0/act_{m}/adspixels?fields=id&limit=100&access_token=@EAAB@&after=…
      → 用 set 收集 id；分页用 paging.cursors.after；最多 50 页
      如果 set 已含 a ⇒ 直接返回 {success:true, alreadyAssigned:true}，不写
3. y = wc(r, a, "shared_accounts", "&business="+c)
      GET /v25.0/{P1}/shared_accounts?fields=id,account_id&limit=100&business={bmId}&access_token=@EAAB@
      —— 轮询 2~3 次(min=2,max=3)，两次集合完全相同才收敛
4. 若 m ∈ y ⇒ 已绑定，不重复 POST
5. 否则 POST /v25.0/{P1}/shared_accounts  (form: business, account_id)
6. 成功后回读 shared_accounts，若仍不含 m ⇒ repairConnection():
      SP(): doc_id=26864782103106185 BizKitSettingsBulkAddAssetToAssetConnectionMutation
            variables:{businessID,fromAssetID:{OBJ1},toAssetIDs:[{广告账户BM资产ID}],
                       connectedAssetTypes:["AD_ACCOUNT"]}
      或（PIXEL 模式）旧式 add/connections
7. 全部失败 ⇒ {success:false,pending:true,submitted:true,msg:"…约10秒内还没查到…可能是 Facebook 同步延迟…"}
```

关键常量：`_l=[0,1000,2000,3000,4000]ms`、`Am=10s`、`Bm={min:2,max:3}`（`:24135`）。

**判定"分配成功"的唯一标准**：`GET /{P1}/shared_accounts` 的 `account_id` 集合里出现目标账户。HTTP 200 不算成功。

### 3.5.3 `permissible_ad_accounts` 的用处

本地 `getPixelAssignEdAdaccounts()` 拿的就是它（§3.2.1）。这是**读侧**——「该像素当前允许哪些广告账户使用」。写侧永远是 `shared_accounts` POST。两者不可混。

## 3.6 移除像素关联（解绑）、分享查询

### 3.6.1 三条 `remove/connections`（`from_asset_type` 有 **两种**，这点容易错）

| 目标 | URL（全部 `POST`，form-urlencoded） | body |
|---|---|---|
| **广告账户**（本地主用） | `https://business.facebook.com/business/objects/remove/connections/?business_id={bm}&from_id={P1}&from_asset_type=events-dataset-new&to_id={accountId}&to_asset_type=ad-account&fb_dtsg={fb_dtsg}&__a=1` | `{__a:1,fb_dtsg,business_id,from_id,from_asset_type:"events-dataset-new",to_id,to_asset_type:"ad-account"}` |
| **合作方 BM** | 同上，`to_asset_type=brand` | 同上（`to_asset_type:"brand"`） |
| **人员** | 同上，`to_asset_type=user` | 同上 |
| 旧/另一版（`from_asset_type=pixel`，带 flowlet） | `…/remove/connections/?business_id={bm}&from_id={P1}&from_asset_type=pixel&to_id={x}&to_asset_type=user\|ad-account\|brand&ads_manager_write_regions=true&_callFlowletID=0&_triggerFlowletID=6289/12737` | `{__a:1,__aaid:0,fb_dtsg,__bid,__user,__hsdp:"@__hsdp@",__hblpn:"@__hblpn@",cquick:"jsc_c_1",ctarget:"https://business.facebook.com",cquick_token:"@cquick_token@"}` |

本地实现 `removePixelCommon(assetType,message)` `background.pretty.js:1466`：

- `message.pixel_id` 是**数组**，每项 `"P1,bmId"` 用逗号分隔（`const [pixelId,businessId]=pixelData.split(",")`）
- `message.account_id` 是数组（账户 ID / 合作方 BM ID / uid）
- `fb_dtsg` 从 storage 取
- 每次请求后 `sleep(1500)`；`limit==1` 时只做一次并直接返回
- **成功判定**：`jsonResponse.payload.success` 存在（`hasPayloadSuccess`），计入 `res[pixelId]++`；`limit==1` 时 `success = !hasError`
- 返回 `{success:true,data:{[pixelId]:成功次数}}`

远端还有两个 GraphQL 版移除（更幂等，推荐 V2 用）：

```http
POST https://business.facebook.com/api/graphql/?_callFlowletID=10290&_triggerFlowletID=10287&qpl_active_e2e_trace_ids=
```

| doc_id | friendly_name | variables | `__crn` |
|---|---|---|---|
| `23922031614068524` | `BizKitSettingsRemoveAssetToAssetConnectionMutation` | `{"businessID","fromAssetID":"{OBJ1}","toAssetID","connectedAssetTypes":["AD_ACCOUNT","BUSINESS_RESOURCE_GROUP"]}` | `…EventsDatasetV2Route` |
| `9533151003450644` | `BusinessToolsRemoveUserAssetConnectionMutation` | `{"businessID","userID","assetID":"{OBJ1}","assetTypes":["EVENTS_DATASET_NEW"],"isDirectAdmin":false}` | `…EventsDatasetRoute` |
| `29323358057307636` | `BizKitSettingsRemovePartnerFromAssetMutation` | `{"businessID","assetID":"{OBJ1}","partnerBusinessID"}` | `…EventsDatasetRoute` |

（`index.d1ca5a22.pretty.js:25008/25024/25040`；三者均带 `__aaid:0, __a:1, fb_dtsg:"@fb_dtsg@", av, __user, __bid, __comet_req:11, server_timestamps`）

### 3.6.2 分享状态查询（前端"分享查询"按钮）

```http
GET /v25.0/{P1}/shared_accounts?fields=id,account_id&limit=100&business={bmId}&access_token=@EAAB@
```
逐页 `&after={cursors.after}`，直到 `paging.next` 为空；`account_id` 是真实账户号（不带 `act_`）。

### 3.6.3 事件统计（`getPurchaseListUrl`，仅供了解）

`background.pretty.js:6180`：`GET https://business.facebook.com/offsite_signals/stats/?start_time={now-2419200}&end_time={now}&query_type=PER_EVENT_TOTALS_WITH_RECEIVED_DATA&data_source_id={P1}&fb_dtsg_ag={fb_dtsg_ag}&__a=1`，
解析 `JSON.parse(text.replace("for (;;);",""))`，缓存 `purchase_{P1}` 10min。

## 3.7 像素模块错误码映射（实测归纳）

| 现象 | 归因 | 处置 |
|---|---|---|
| `code 10` on `/{P1}/agencies` | 该边不存在 / 无 BM 级 ads_management | 改用 `.business(bm)` 字段查询 + BizKit OBJ1 写 |
| `code 10` on `shared_accounts` POST | EAAB 与像素归属 BM 不匹配，或缺少 `business` 参数 | 用 `business={BM}`，并先跑幂等检查 |
| `assigned_partners.data = []` | 缺 `.business({bm})` 修饰符 | 加修饰符 |
| `BizKit … 1357031` | 会话 `fb_dtsg` 失效或 `__crn` 不匹配 | 重取 fb_dtsg/lsd；核对 `__crn` |
| `result_type: "FAILURE"` | 资产连接接口拒绝（权限/状态/已存在冲突） | 走 `pending:true`，先查后重试 |
| `code 3944` / `1752188` | 合作方 BM 校验的常规拒绝（已在 `suppressErrorCodes`） | 视为业务态，不弹错 |
| `1690114` | BM 创建数量上限 | 提示升配 |

---

# 第四部分 模块 2：公共主页（Page / ProfilePlus）

## 4.1 主页列表与 Page Token

### 4.1.1 本地

`pageTokenUrl`（已解密）= `https://adsmanager-graph.facebook.com/v18.0/me/accounts?fields=access_token,name,id&limit=500&access_token=`

`getPageTokens(eaai, action)` `background.pretty.js:1149`：

```text
key = eaai.substring(0,4) + "PageToken"          // 缓存按 token 前缀分桶
if (!cache || action===1) {
   storage.remove(["EAABPageToken","EAAGPageToken","EAAIPageToken"])   // 清三桶旧缓存
   GET pageTokenUrl + eaai
   if (data.data.length===0) → submitError(0,6) 并 throw "No page tokens found."
   syncsave(key, data.data, 10min)
}
return pageToken   // [{access_token,name,id}, ...]
```

`getPageInfo()` `background.pretty.js:1809` = `getPageTokens(await getEAABToken(), true)`（**强制刷新**，且用 EAAB 而不是 EAAI）。
`getBmInfoList()` `:1714` = `GET getBmuserListUrl.replace("_token_", token)`，只取原始 JSON，不补 `bmtype/isRestricted`。
`getBmuserList()` `:1694` = 在 `getBmInfoList` 基础上，对每个 BM 串行补 `bmtype`（`fetchBMType`）与 `isRestricted`（`fetchIsRestricted`），`sleep(200)`，缓存 `bmuser_list` **3min**。

### 4.1.2 远端（字段更全，建议 V2 抄这个）

`getFacebookPageList()` `index.d1ca5a22.pretty.js:15954`：

```http
GET https://graph.facebook.com/v18.0/me/accounts
    ?fields=additional_profile_id,location,website,phone,emails,picture,business,category,
            likes,link,is_published,id,name,access_token,fan_count,country_page_likes,
            page_created_time,promotion_ineligible_reason,promotion_eligible,verification_status
    &limit=200&access_token=@token@
```

**降级策略**（关键）：先 `@token@`（EAAI），若 `data.error` 存在 → 换 `@EAAB@` 重试一次（`:15964-15965`）。
`getPageRoles(pageId)` `:15966`：

```http
GET https://graph.facebook.com/v18.0/{pageId}
    ?fields=roles.limit(100){name,id},name,id,access_token&access_token=@EAAB@
```

## 4.2 主页管理员授权（Graph 路线，最稳）

### 4.2.1 新增管理员 `addPageRole`

`index.d1ca5a22.pretty.js:15982`：

```http
POST https://graph.facebook.com/v18.0/{pageId}/assigned_users
Content-Type: application/json

{
  "user": "{目标 uid}",
  "tasks": [
    "MANAGE","CREATE_CONTENT","MODERATE","MESSAGING","ADVERTISE","ANALYZE",
    "MODERATE_COMMUNITY","MANAGE_JOBS","PAGES_MESSAGING","PAGES_MESSAGING_SUBSCRIPTIONS",
    "READ_PAGE_MAILBOXES","VIEW_MONETIZATION_INSIGHTS","MANAGE_LEADS",
    "PROFILE_PLUS_FULL_CONTROL","PROFILE_PLUS_MANAGE","PROFILE_PLUS_FACEBOOK_ACCESS",
    "PROFILE_PLUS_CREATE_CONTENT","PROFILE_PLUS_MODERATE","PROFILE_PLUS_MODERATE_DELEGATE_COMMUNITY",
    "PROFILE_PLUS_MESSAGING","PROFILE_PLUS_ADVERTISE","PROFILE_PLUS_ANALYZE","PROFILE_PLUS_REVENUE",
    "PROFILE_PLUS_MANAGE_LEADS","CASHIER_ROLE"
  ],
  "access_token": "@EAAB@"
}
```

> 这 25 项就是**「新版公共主页（ProfilePlus）全权限」的完整 task 集合**：传统 13 项 + `PROFILE_PLUS_*` 11 项 + `CASHIER_ROLE`。
> 想只给部分权限，就从这里做子集（例如只要内容运营 → 去掉 `ADVERTISE/ANALYZE/VIEW_MONETIZATION_INSIGHTS/PROFILE_PLUS_REVENUE/CASHIER_ROLE`）。

### 4.2.2 移除管理员 `deletePageRole`

`index.d1ca5a22.pretty.js:15974`：

```http
DELETE https://graph.facebook.com/v19.0/{pageId}/assigned_users?user={uid}&access_token=@EAAB@
```

（注意 version 是 **v19**，跟新增的 v18 不一致——照抄别统一）

### 4.2.3 失败判定

`assigned_users` 成功回 `{success:true}`；失败回 `{error:{code,message,error_user_msg}}`。
建议按 `code ∈ {10,200,294,3944}` 分类为「权限/业务拒绝」，`{4,17,32,613}` 分类为「限流/需重验」。

## 4.3 ProfilePlus 授权（新版公共主页专业面板）—— doc_id 矩阵

全部打 `POST https://www.facebook.com/api/graphql/`，基座参数 `W`（`:15923`，同 §2.2 但**无 `server_timestamps` 之外的差异**），`Content-Type: application/x-www-form-urlencoded`。

| 动作 | friendly_name | doc_id | variables |
|---|---|---|---|
| **邀请管理员（授权）** | `ProfilePlusCoreAppAdminInviteMutation` | `5707097792725637` | `{"input":{"additional_profile_id":"{uid}","admin_id":"{目标uid}","admin_visibility":"Unspecified","grant_full_control":false,"actor_id":"{uid}","client_mutation_id":"4"}}` |
| 邀请前预检（含完全控制） | 同上 | `31130032126595592` | 同上，但 `grant_full_control:true`、`client_mutation_id:"2"` |
| 另一变体 | 同上 | `8187120174729671` | 同结构（第三个入口，代码里与上两者并存） |
| **取消邀请** | `ProfilePlusCancelAdminInviteMutation` | `7111458788906555` | `{...}` |
| **移除管理员** | `ProfilePlusRemoveCoreAppAdminMutation` | `9529441547128945` | `{"input":{...}}`（`:16689`） |
| 移除机构（Agency） | `ProfilePlusRemoveAgencyMutation` | `5189585554406306` | `{...}` |
| 解除企业请求 | `ProfilePlusReleaseFromBusinessRequestMutation` | `8040928035925092` | `{...}` |
| 权限列表根查询 | `CometProfilePlusAdminPermissionsRootQuery` | `7549643858456643` | — |
| 加权限搜索数据源 | `useProfilePlusAddPermissionsSearchDataSourceQuery` | `5392745507474339` | — |
| 新版主页创建 | `AdditionalProfilePlusCreationMutation` | `4722866874428654` / `23863457623296585` | — |
| BizKit 版创建 | `BizKitSettingsCreateAdditionalProfilePlusMutation` | `24040062452298715` / `24913128241667722` | — |

`additional_profile_id` 就是**专业主页/公共主页的数字 ID**；`actor_id` 是操作者 uid；两者在本实现里常相同（操作自己主页时）。

## 4.4 重验后授权：`ProfilePlusMarkReauthedMutation`（`doc_id=24066063156313418`）

### 4.4.1 完整表单（必须逐字对齐，否则后台拦截器直接抛 `FB_PASSWORD_ENCRYPTION_FAILED`）

```http
POST https://www.facebook.com/api/graphql/
Content-Type: application/x-www-form-urlencoded

av={uid}
__aaid=0
__user={uid}
__a=1
__req=h
__hs=@__hs@
dpr=2
__ccg=EXCELLENT
__rev=@__rev@
__s=@__s@
__hsi=@__hsi@
__dyn=@__dyn@
__csr=
__comet_req=1
fb_dtsg=@fb_dtsg@
jazoest=@jazoest@
lsd=@lsd@
__spin_r=@__spin_r@
__spin_b=@__spin_b@
__spin_t=@__spin_t@
__crn=comet.genericcometdonotuse.CometProfilePlusProfessionalDashboardAdminPermissionsRoute
fb_api_caller_class=RelayModern
fb_api_req_friendly_name=ProfilePlusMarkReauthedMutation
variables={"input":{"password":{"sensitive_string_value":"__FBSPIDER_FACEBOOK_PASSWORD_V5__"},"actor_id":"{uid}","client_mutation_id":"1"}}
server_timestamps=true
doc_id=24066063156313418
```

以及**扩展侧附加字段**（不进 body，只在消息里）：`facebookPasswordEncryption:{version:5,password:"<明文>"}`。

### 4.4.2 重验通过后的授予/移除

重验本身只是"解锁"；随后**必然**再调 §4.3 的 `ProfilePlusCoreAppAdminInviteMutation`（授权）或 `ProfilePlusRemoveCoreAppAdminMutation`（撤权）。
远端 UI 顺序（可从 `reauthCheck`/`invite` 命名与调用点推出）：`ProfilePlusMarkReauthedMutation` → `ProfilePlusCoreAppAdminInviteMutation`。

### 4.4.3 备用二次验证（非密码路径）

| 动作 | friendly_name | doc_id | variables |
|---|---|---|---|
| 拉验证上下文 | `TwoStepVerificationRootQuery` | `7956533077718689` | `{"encryptedContext","isLoginChallenges":false,"isPreAuthentication":false}` |
| 发码 | `useTwoStepVerificationSendCodeMutation` | `7767429506681192` | `{"encryptedContext","challenge","maskedContactPoint"}` |
| 校验码 | `useTwoFactorLoginValidateCodeMutation` | `7404767032917067` | `{"code":{"sensitive_string_value":"<code>"},"method","flow":"SECURED_ACTION","encryptedContext","maskedContactPoint"}` |

## 4.5 `Module 709 registerMaterialBackground` —— **纠正：它跟主页管理无关**

`background.pretty.js:2523-3564`（`registerMaterialBackground()` 在 `:3530`）。它是一个**素材库（DFS）上传代理**，服务于 `content-material.js` + `inject/material-hook.js` 抓取 Facebook 广告库（`ads/library`）的广告素材。

| 消息 | 处理器（`:3502`） | 返回 |
|---|---|---|
| `material:config` | 读 DFS `/config` | `{saveEnabled, realm, ok:true}` |
| `material:saved_ids` | 按 `platform`/`source_type` 查已存 | `{ids:[...]}` |
| `material:enqueue` | 归一化 `record` + `thumb` → 入队 | `{task}` |
| `material:queue_list` | 队列快照 | `{tasks}` |
| `material:queue_retry` / `_remove` / `_clear` | 队列运维 | 同 |
| `material:open_library` | `tabs.create({url:"https://fbspider.com/#/materialLibrary/index"})` | `{}` |
| `material:download` | `chrome.downloads.download` | `{downloadId}` |
| `material:fetch` | 代理抓取（`proxyFetch`，`hostAllowed` 白名单） | 原始响应 |
| `material:open_site` | 打开 `https://fbspider.com/` | `{}` |

安全边界：`trustedMaterialSender(sender, chrome.runtime.id)`（`:3366`）——只接受**扩展自身**的 sender，页面脚本无法直连；`ok:false, code:"FORBIDDEN"` 兜底。
上传通道：`createDfsClient`（`:2550`）→ `dfsBase()`（`site.apiOrigin`，即 `https://api.fbspider.com`），token 取 `auth_token`（`Bearer …`），分片 `putChunk` + `sha256Hex` 校验，队列用 `chrome.storage.local` 持久化 + `chrome.alarms` 续跑。

**结论**：`material:*` 是素材抓取/入库，不是「主页管理员授权」。主页侧的真实消息只有 `getPageInfo` / `getSourceCode` / `EXECUTE_SCRIPT`。

## 4.6 主页/账号受限与质量查询

| 用途 | URL / doc_id | variables |
|---|---|---|
| 个人资产质量 | `POST www.facebook.com/api/graphql/?_flowletID=1&_triggerFlowletID=2`，doc `5196344227155252` (`AccountQualityUserPagesWrapper_UserPageQuery`) | `{"assetOwnerId":"@c_user@"}`，基座含 `session_id:"@session_id@"`、`__aaid:1` |
| 单页资产质量 | 同上，doc `7258496670911682` (`AccountQualityHubAssetViewQuery`) | `{"assetOwnerId":"@c_user@","assetId":"{pageId}"}` |
| 资产归属质量 | doc `9283346345017350` / `7991859720929941` (`AccountQualityHubAssetOwnerViewQuery`/`AssetViewQuery`) | — |
| 主页停用/恢复 | doc `7688080687969468` (`ReactivateProfileRootQuery`) / `6203641793029011`,`6365256943526229`,`9868446276528106` (`ReactivateProfileMutation`) | `{"profile_id":"{uid}","scale":1}` |

---

# 第五部分 模块 3：BM（Business Manager）

## 5.1 BM 全景、等级（BM1/BM5）、受限状态

### 5.1.1 BM 列表

| 用途 | 来源 | 关键点 |
|---|---|---|
| 本地 `getBmuserList` | `getBmuserListUrl`（§3.1 已解密） | `limit=700&summary=1`，字段含 `partner_relationships.limit(100){id}`、`business_users`、`permitted_roles`、`sharing_eligibility_status`、`is_disabled_for_integrity_reasons`、`can_use_extended_credit`、`verification_status` |
| 远端新版 | `PR()` `index.d1ca5a22.pretty.js:22501` → `https://adsmanager-graph.facebook.com/v16.0/me/businesses?fields=<TR>&limit=20&after=…&access_token=@token@` | `TR` = `created_by,is_disabled_for_integrity_reasons,can_use_extended_credit,name,profile_picture_uri,id,verification_status,sharing_eligibility_status,created_time,permitted_roles,can_add_or_create_page` |
| 远端批量详情 | `OR()` `:22510` → batch `/{bmId}?fields=id,name,profile_picture_uri,created_time,verification_status,is_disabled_for_integrity_reasons,can_use_extended_credit` | `POST /?batch=[{id,method:"GET",relative_url}]&access_token=@token@` |

### 5.1.2 等级 `fetchBMType`

本地 `background.pretty.js:1674` / 远端 `:22984` 完全一致：

```http
POST https://business.facebook.com/business/adaccount/limits/?business_id={bmId}
Content-Type: application/x-www-form-urlencoded

__a=1&fb_dtsg=@fb_dtsg@&lsd=@lsd@&locale=en_US&dpr=1
```

解析：`JSON.parse(text.replace("for (;;);","")).payload.adAccountLimit` → `"BM"+n`（`0` 也照拼，即 `BM0`；远端 `||"1"` 兜底成 `BM1`）。

### 5.1.3 受限 `fetchIsRestricted`

```http
POST https://www.facebook.com/api/graphql/
Content-Type: application/x-www-form-urlencoded

__a=1&fb_dtsg=@fb_dtsg@&lsd=@lsd@&locale=en_US&dpr=1
&variables={"entity_id":"{bmId}","action":null}
&doc_id=3920167502944037        // = 0xded8daaf0f725
```

解析：`obj.data.data.isRestricted` → `String(...)`。**这个 doc_id 是十进制写法，别写成 hex**。

## 5.2 BM 人员列表（People）

### 5.2.1 GraphQL 分页（主路）

`BizKitSettingsPeopleTableListPaginationQuery`，`doc_id=26929347616691112`（本地 `isFullBmInviteLog` 也认这个；远端 `getBmPeopleTableListByGraph()` `:22952`）：

```http
POST https://business.facebook.com/api/graphql/?_callFlowletID=0&_triggerFlowletID=17819&qpl_active_e2e_trace_ids=
Content-Type: application/x-www-form-urlencoded

<Se 基座>
&av={uid}&__user={uid}&__bid={bmId}
&__crn=comet.bizweb.BusinessCometBizSuiteSettingsBusinessUsersRoute
&fb_api_caller_class=RelayModern
&fb_api_req_friendly_name=BizKitSettingsPeopleTableListPaginationQuery
&doc_id=26929347616691112
&variables={"asset_types":null,"businessAccessType":[],"businessAccountTypes":[],
            "businessUserStatusType":[],"cursor":"","first":<pageSize>,
            "isUnifiedSettings":true,"orderBy":"MOST_RECENTLY_CREATED",
            "permissions":[],"searchTerm":"","shouldUseNewEmptyState":false,
            "id":"{bmId}",
            "__relay_internal__pv__BizKitSettingsPeopleEmptyStaterelayprovider":false}
```

响应：`data.data.business.business_users_and_invitations.edges[]`
（远端还有一处从 `data.data.node.business_users_and_invitations` 读，按 `edges → data → node` 多形态兜底，`index.ae014494.pretty.js:7361`）

### 5.2.2 Graph 路线（更简单，用于人员角色）

```http
GET https://graph.facebook.com/{ver}/{bmId}/{business_users|system_users}?fields=id,name,role,email&limit=200&access_token=@EAAB@
```
（`index.d1ca5a22.pretty.js:25120 getBmPeopleRoles`，两路 `Promise.all` 合并去重）

## 5.3 BM 成员邀请（A 邀请 B）

### 5.3.1 Graph `business_users`（**实际在用的写路**）

`index.d1ca5a22.pretty.js:22481 jR()`：

```text
校验：emails 非空数组、bmId 数字、roleType ∈ {full,staff}
版本分支：
  v17 模式 → POST adsmanager-graph.facebook.com/v17.0/…（batch 端点）
             relative_url = "v3.0/{bmId}/business_users"
             body = brandId={bmId}&email={email}&roles=["DEFAULT","MANAGE","DEVELOPER","EMPLOYEE",
                    "ASSET_MANAGE","ASSET_VIEW","PEOPLE_MANAGE","PEOPLE_VIEW",
                    "PARTNERS_VIEW","PARTNERS_MANAGE","PROFILE_MANAGE"]   (full)
                    或 ["EMPLOYEE"]                                        (staff)
  v25 模式 → POST graph.facebook.com/v25.0/…（batch 端点）
             relative_url = "v25.0/{bmId}/business_users"
             body = email={email}&role=ADMIN|EMPLOYEE
批量封装：
  POST https://[adsmanager-]graph.facebook.com[/v17.0]?suppress_http_code=1&locale=en_US
       &access_token=@token@&format=json&pretty=0&transport=cors
  body = method=post&batch=[{"method":"POST","relative_url":"…/business_users","body":"…"}, …]
       &pretty=0&suppress_http_code=1
```

> **凭证是 `@token@`（EAAI），不是 EAAB。** 这是与像素侧最大的差别，也是你们若用 EAAB 打 `business_users` 会 200+空 的原因之一。

单发（非 batch）形态也存在：`POST /{bmId}/business_users`（`isFullBmInviteLog` 的 `isInvitePost` 正则 `^\/(?:v\d+(?:\.\d+)?\/)?[1-9]\d*\/business_users\/?$`，`background.pretty.js:3578`）。

### 5.3.2 角色/权限常量

| 场景 | 常量 | 值 |
|---|---|---|
| 新版 BM 邀请（People 邀请弹窗） | `Yj` `:20727` | `full` → `["151821535410699","610690166001223","864195700451909","186595505260379"]`；`advertise` → 前 3 个；`view` → `["151821535410699"]` |
| 数据集/像素授权 | `Lm` `:24418` | `["187605565181235","430026361371672","858333324749217","213091122906638"]` |
| Graph v17 roles | `NR` `:22450` | `full:"ADMIN"`, `staff:"EMPLOYEE"` |

### 5.3.3 扩展侧的分类器（计费闸门，抄它的判定逻辑即可复刻"日志完整性"）

`Module 373 isFullBmInviteLog` `background.pretty.js:3579`：

```text
① POST + host∈{graph.facebook.com, adsmanager-graph.facebook.com}
   + path 匹配 ^/(?:v\d+(?:\.\d+)?/)?[1-9]\d*/business_users/?$   → true
② POST + business.facebook.com/api/graphql
   + business_action==="invite_bm_users"
   + (!business_module || ==="business_management")
   + (doc_id==="26929347616691112" || friendly==="BizKitSettingsPeopleTableListPaginationQuery") → true
③ POST + host∈GRAPH_HOSTS + path 为 "" 或 "/vX.Y"
   + body/query 的 batch 数组里 **任一** 子项是 business_users POST → true
```

## 5.4 邀请链接生成 / 读取 / 接受（B 端）

### 5.4.1 生成（A 端）

A 端拿到的是 `https://business.facebook.com/invitation/?token=…` 形式。本地扩展的 `getBusinessJoinToken` **不生成**链接，它只做"**接收所需的 Ads Manager 凭证**"校验：

`Module 558 readBusinessJoinToken()` `background.pretty.js:2214`：

```text
入参 expectedActorId 必须 ^[1-9]\d*$
1. owner = chrome.cookies.get(c_user)        // 3s 超时
2. owner 必须存在且 === expectedActorId，否则 accountChanged=true
3. token = getEAABToken()，必须 /^EAAB[A-Za-z0-9]+$/ 且已 trim
4. profile = graph.facebook.com/v18.0/me?fields=id,name&access_token=token
5. profile.id 必须 === expectedActorId
6. 返回 {success:true,status:"authenticated",data:{id,token,tokenSource:"adsmanager"}}
   失败：{success:false,status:"unavailable",transient:true,error:"…",accountChanged}
   未登录：{success:false,status:"unauthenticated",transient:false}
```

对应 L2 消息 `callBusinessJoinTokenMethod` → `contentBusinessJoinTokenReply`（`content-main.pretty.js:174-188`）。

### 5.4.2 读取邀请详情（B 端，**替代 `/{bmId}/received_requests`**）

`index.d1ca5a22.pretty.js:22278-22400`：

```http
GET https://business.facebook.com/invitation/?token={token}&chosen_account_type&invite_join_id&biz_login_source&join_id
credentials: include
```

从 HTML 里抠三段内嵌 JSON：

| 锚点 | 提取方法 | 字段 |
|---|---|---|
| `["CurrentUserInitialData",[],{…}]` | `sd(html,"CurrentUserInitialData")`（`:[…]` 配对扫描 + `JSON.parse`） | `USER_ID`（校验登录账号一致） |
| `"constructor":{"__m":"BusinessInvitationPageView.react"}` 后跟 `"props":{…}` | `zr(html,"BusinessInvitationPageView.react")` | `businessID`、`businessName`、`inviteID`、`token`、`inviteeEmail`、`requestStatus`（`4`=已过期）、`shouldShowEmailVerificationModal` |
| `BusinessToolsF3UnifiedLoginPageView.react` | 同上 | `isFromInvitationFlow`（`false`/缺失 → 返回了登录页，需先登录） |

失败枚举：`expired` / `email_verification` / `login_required` / `account_selection` / `invitation_unavailable` / `unrecognized_page`。

### 5.4.3 接受邀请 —— **`doc_id=6857625997606127`，端点不是 business.facebook.com**

`index.d1ca5a22.pretty.js:22411 FR()`：

```http
POST https://b-graph.facebook.com/graphql?locale=en_US
Content-Type: application/x-www-form-urlencoded
credentials: include

access_token={EAAB}
&doc_id=6857625997606127
&variables={"input":{
    "first_name":"{名}",
    "last_name":"{姓}",
    "user_preferred_business_email":"{邮箱}",
    "invitation_token":"{token}",
    "receive_marketing_messages":false
  }}
```

> ⚠️ **三个致命细节**：
> 1. host 是 **`b-graph.facebook.com`**（Business Graph），不是 `business.facebook.com/api/graphql`，也不是 `graph.facebook.com`。
> 2. 凭证是 **`access_token=EAAB` 放 body**，**完全不用 `fb_dtsg/lsd/__*`**。
> 3. `invitation_token` 来自 §5.4.2 的 `inviteID`/`token`，且入参**没有 business_id** —— BM 由 token 自身绑定。

**成功判定**（`_m()` `:22435`）：

```text
成功 ⇔ HTTP<400
      ∧ data.errors 为空
      ∧ data.extensions.is_final !== false
      ∧ data.data.bizapp_accept_invitation 存在且 error===null
      ∧ (success===true ∨ accepted===true ∨ 含 invitation_token 字段)
特殊：唯一错误 code=1690221 且 api_error_code=104004 → status="already_member"（已是成员，非失败）
其余 → status="unknown"（结果未确认，勿重复提交）
```

### 5.4.4 移除/取消/离开（`qj()`）

`index.d1ca5a22.pretty.js:20606`：

```http
POST https://graph.facebook.com/v19.0/{targetId}
     ?access_token=@EAAB@&_callFlowletID=5643&_triggerFlowletID=5643
Content-Type: application/x-www-form-urlencoded

method=delete&access_token=@EAAB@
```

`targetId` 语义由 `bmBillingTarget.action_code` 决定：
`remove_admin`（移除成员/隐藏管理员）、`cancel_invitation`（取消邀请）、`leave_business`（退出 BM）、`remove_page`（移出主页）。
取消邀请另有 GraphQL 版：`classifyExtensionBmRequest` 里 `doc_id 9860833383975420` 被显式 `return null`（见 §6.2）。

## 5.5 `getHidde` / `deleteHiddeAdminUrl`（隐藏管理员）

### 5.5.1 枚举 `getHidde` `background.pretty.js:5938`

```text
入参 account_id: string[]（"**" = 全量）、single(0|1)
若 single=1：直接对 account_id 逐个 fetch
否则：
  GET adlistUrl + token  → me/adaccounts?…users.limit(500)…
  过滤出目标账户；对每个账户：
    GET https://adsmanager.facebook.com/ads/manager/account_settings/information/?act={accountId}
    正则 window.location.replace\("([^"]+)"\); → 该账户其实是 BM 作用域，收集跳转 URL（bmurllist）
    正则 accountUsers:(.*?),adColumnSizes → 取出隐藏管理员 JSON 串
  再对 bmurllist 逐个 GET（8s 超时 / 每个）
返回 {adlist:[…去 users/userpermissions 后…], hidde:[{accountId,data}]}
```

### 5.5.2 删除 `deleteHiddeAdmin` `background.pretty.js:6066`

```http
GET https://adsmanager-graph.facebook.com/v16.0/act_{accountId}/users/{userId}
    ?method=DELETE&suppress_http_code=1&locale=en_US&access_token={EAAI_token}
Content-Type: application/x-www-form-urlencoded
```

> 用 **EAAI**（`token`），不是 EAAB。判定：`data.error` 存在 → `{success:false,data:error.message}`。

## 5.6 BM 创建 / 改名 / 广告账户 / WhatsApp / APP

| 动作 | 端点 | doc_id | 关键 variables |
|---|---|---|---|
| 创建 BM | `POST business.facebook.com/api/graphql/` | `7780408488685584` (`useBusinessCreationMutationMutation`) | `{"input":{"client_mutation_id":"1","actor_id","business_name","user_first_name","user_last_name","user_email","creation_source":"BM_HOME_BUSINESS_CREATION_IN_SCOPE_SELECTOR","entry_point":"UNIFIED_GLOBAL_SCOPE_SELECTOR"}}`；body 里 `variables` 需 `.replace(/@/g,"\\u0040")`（`:20667`） |
| 改名 | 同上 | `7893672220672612` (`BizKitSettingsUpdateBusinessBasicInfoMutation`) | `{"input":{"business_id","business_name",...}}`，带 `fb_api_analytics_tags:["qpl_active_flow_ids=558504925"]` |
| 申请广告账户访问 | 同上 | `23962130140039997` **与** `7293074874139866`（同 friendly，两个入口） | `{"input":{"actor_id","client_mutation_id":"1","ad_account_id","permitted_roles":[…],"permitted_tasks":[],"requesting_business_id"}}`（`:20760`） |
| 创建广告账户 | 同上 | `6547144472027848` (`BizKitSettingsCreateAdAccountMutation`) | `{"businessID","adAccountName","timezoneID":"<str>","currency","endAdvertiserID"}`（`:20916`） |
| 撤销系统用户 token | 同上 | `23892262370416074` (`BizKitSettingsSystemUserAccessTokenRevocationModalMutation`) | `{...}`（`:21538`） |
| 计划删除 BM | 同上 | `25722797610721024` (`BizKitSettingsScheduleBusinessPortfolioForDeletionMutation`) | `{"businessID"}` |
| 删除资格预检 | 同上 | `29710299478615337` (`BizKitSettingsBusinessInfoDeleteBusinessEligibilityCheckModalQuery`) | `{"businessID"}` |
| 创建 WhatsApp | `GET graph.facebook.com/graphql?...&access_token=@whatsapp_business_token@` | `29701466519469036` (`useCreateWhatsAppBusinessAPIAccountMutation_…`) | `{"input":{"actor_id","business_id","app_id","friendly_name","timezone_id","api_account_type":"SELF","creation_source":"BUSINESS_MANAGER","partner_business_id":{bm},"product":"SELF",…}}`（`:20908`） |
| 创建 APP | `POST developers.facebook.com/apps/async/create/?app_party=third&app_owner_type=1&app_creation_source=business_manager` | 无 | 表单 `basic_name,basic_email,business,app_use_case_business_use=DIRECT_INTEGRATOR,app_use_cases[0..3]=WHATSAPP_BUSINESS_MESSAGING|THREADS_API|APP_INSTALL_ADS|MARKETING_API_ADS_MANAGEMENT` + `facebookAppPassword` 二次确认（`:20919`） |
| 移除合作方 BM | `POST business.facebook.com/api/graphql/?_callFlowletID=0&_triggerFlowletID=0` | `27615008214806364` (`BizKitSettingsRemoveBusinessPartnerMutation`) | `{"businessID","partnerBusinessID"}` + `__crn:…BMPartnersRoute`（`:20628`） |
| 移除客户广告账户 | `POST adsmanager-graph.facebook.com/v16.0/{bmId}/client_ad_accounts?access_token=@EAAB@&__cppo=1` | 无 | `_reqName=object:brand/client_ad_accounts&_reqSrc=AdAccountActions.brands&adaccount_id=act_{id}&method=delete`（`:20618`） |

**成功判定范式**（远端统一）：`JSON.parse(text.replace(/^\s*for\s*\(;;\);\s*/,""))` 后
- 有 `data.errors[]` / `error` → 失败
- `data.data.<mutation_key>.id` 或 `.business.id` / `.ad_account.id` → 成功（按 mutation 取不同 key，如 `bizkit_create_business`、`business_settings_create_ad_account`、`xfb_create_whatsapp_business_api_account`）
- 全部不明 → `status:"unknown"`（**必须**提示"结果未确认，勿重复提交"）

## 5.7 BM 计费闸门（这是"为什么很多 doc_id 只出现在分类字典里"的原因）

`classifyExtensionBmRequest()`（本地 `background.pretty.js:5504` / 远端 `BmEditIcon.34d20556.pretty.js:47` 一份**逐字复制**的版本）不是权限校验，而是**计费分类器**：

```text
分类结果 { action_code, bm_id, fb_id?, target_id? }
sharedActions = {"add_partner","add_ad_account","unsupported_write"}
只在以下任一条件成立时"上报"：
  message.bmBilling || message.bmBillingTarget || business_module ∈ {"business_management","business_creation"}
  或 (action_code 不属于 sharedActions) 且 (action_code!=="remove_admin" 或 有 bm_id)
```

计费 API（`api.fbspider.com`，`site.apiOrigin`）：

| 端点 | 作用 |
|---|---|
| `GET /api/bm/billing/entitlement` | 套餐/额度/模式（`off`/`shadow`/`enforce`） |
| `POST /api/bm/billing/preview` | 批量预检 `{protocol_version,idempotency_key,batch_id?,items[]}` |
| `POST /api/bm/billing/reservations` | 占位（含 `preview_version`） |
| `POST /api/bm/billing/dispatch` | 逐条放行 `{operation_id,fb_id,protocol_version}` → `permit` |
| `POST /api/bm/billing/cancel` | 取消（task_id / operation_id） |
| `POST /api/bm/billing/renew` | 60s 心跳续占 |
| `GET /api/bm/billing/slots` `cycles` `tasks` `operations` | 运维查询 |

请求头：`Authorization: Bearer <auth_token>`、`Content-Type: application/json`、`X-Fbspider-Version`、`X-Fbspider-Channel`；`redirect:"error"`、`credentials:"omit"`。
`permit` 会被塞进 `request.bmBilling` 一起下发给 Facebook 请求（扩展侧 `guardFor(...).before()`，`background.pretty.js:5553`）。

**对我们的意义**：这些 `doc_id` 是"需要付费授权才放行"的写操作清单，**不是**权限要求。我们自己复刻时完全不需要这一层，但可以拿它当"高危写操作清单"。

---

# 第六部分 `doc_id` / `friendly_name` 对照总表

## 6.1 本地扩展内置（11 个 documents + 9 个 mutations）

`background.pretty.js:5498-5501`（远端 `BmEditIcon…:43` 完全同构）：

| doc_id | action_code | friendly_name |
|---|---|---|
| `7780408488685584` | `create_business` | `useBusinessCreationMutationMutation` |
| `7893672220672612` | `rename_business` | `BizKitSettingsUpdateBusinessBasicInfoMutation` |
| `23892262370416074` | `revoke_system_user_tokens` | `BizKitSettingsSystemUserAccessTokenRevocationModalMutation` |
| `25722797610721024` | `schedule_business_deletion` | `BizKitSettingsScheduleBusinessPortfolioForDeletionMutation` |
| `23962130140039997` | `add_ad_account` | `BizKitSettingsRequestAdAccountAccessMutation` |
| `7293074874139866` | `add_ad_account` | `BizKitSettingsRequestAdAccountAccessMutation` |
| `27615008214806364` | `remove_partner` | `BizKitSettingsRemoveBusinessPartnerMutation` |
| `27839253259098711` | `add_partner` | `BizKitSettingsAddPartnerToAssetMutation` |
| `6547144472027848` | `create_ad_account` | `BizKitSettingsCreateAdAccountMutation` |
| `29701466519469036` | `create_whatsapp` | `useCreateWhatsAppBusinessAPIAccountMutation_CreateWhatsAppBusinessAPIAccountMutation` |
| `6857625997606127` | `accept_invitation` | （无 friendly，走 b-graph） |

`mutations` 9 条即上表去掉 `accept_invitation`、把 `add_ad_account` 合并后的 9 个 `friendly_name`。

**两条特殊规则**（`classifyExtensionBmRequest` 里显式写死）：
- `doc_id === "9860833383975420"` → **返回 `null`（不分类、不计费）**。该 doc 实为 `BusinessCometSettingsAsyncExportBusinessHistoryModalMutation`（BM 历史导出），`index.ae014494.pretty.js:3056`。
- `friendly === /CreateAdditionalProfilePlus/` → 返回 `null`（新版主页创建不计费）。
- `/\/apps\/async\/create\/?$/` → `create_app`；`/createBusiness|CreateBusiness|BusinessCreation/` → `unsupported_write`；其它 `*Mutation` → `unsupported_write`。

## 6.2 远端 bundle 全量（104 个，去重）

取自 `index.d1ca5a22.js`，与 friendly_name 的配对见 `_rea/web/docid-friendly.json`。分组（★ = 本文已给出可执行契约）：

**BM 写/读**
`7780408488685584` useBusinessCreationMutationMutation ★ · `7893672220672612` BizKitSettingsUpdateBusinessBasicInfoMutation ★ · `23892262370416074` 系统用户 token 撤销 ★ · `25722797610721024` 计划删除 BM ★ · `29710299478615337` 删除资格预检 ★ · `23962130140039997`/`7293074874139866` RequestAdAccountAccess ★ · `27615008214806364` RemoveBusinessPartner ★ · `27839253259098711`/`9104467643012543` AddPartnerToAsset ★ · `9794646500614064`/`27487406087539832` AddPartnerToAssetByBusinessID 校验 ★ · `29323358057307636` RemovePartnerFromAsset ★ · `23922031614068524` RemoveAssetToAssetConnection ★ · `6547144472027848` CreateAdAccount ★ · `29701466519469036` CreateWhatsApp ★ · `26929347616691112` PeopleTableListPagination ★ · `24040566188906095` BusinessAssetsListPagination ★ · `27883096114632444` AssetStatusBanner ★ · `30548226508157414` AssetStatusBannerQuery(变体) · `28567553616195545` AssetToAssetConnectionListContainer ★ · `26864782103106185`/`6766079193404375` BulkAddAssetToAssetConnection ★ · `24040062452298715`/`24913128241667722` CreateAdditionalProfilePlus · `26996655476629791` ShareAssetsToPartnerEnterBusinessIDModalPartnerQuery · `9178695645547396` BusinessCometBizSuiteSettingsPartnersRootQuery · `23907668835488920` …BusinessInfoV3ViewContainerQuery · `25585112271112600` BusinessAssetsListPaginationQuery(变体) · `37152132261069296` UnifiedGlobalBusinessMigrationModalWrapperQuery · `28897684323181914` BSHEnforcedEntityGAMEDetailsRootQuery

**资产/权限（BusinessTools）**
`8487572748017556` AssignAssetsToPartnersAssetListContainer ★ · `8279807805447417` BulkAssignAssetsToPartnersMutation · `8425734434181768` ModalSharingAgreementQuery · `8519783498080407` AssignUserToAssetModalMutation ★ · `9683968218327721` AssignUserToAssetModalMutation(列表变体) · `9763509240363061`/`5337841202999126` AssignUserToAssetUserListContainerQuery · `9533151003450644` RemoveUserAssetConnectionMutation ★ · `29467449939537238` AssignUserToAssetModalMutation(变体)

**主页/ProfilePlus**
`5707097792725637`/`31130032126595592`/`8187120174729671` ProfilePlusCoreAppAdminInviteMutation ★ · `7111458788906555` ProfilePlusCancelAdminInviteMutation · `9529441547128945` ProfilePlusRemoveCoreAppAdminMutation · `5189585554406306` ProfilePlusRemoveAgencyMutation · `8040928035925092` ProfilePlusReleaseFromBusinessRequestMutation · `7549643858456643` CometProfilePlusAdminPermissionsRootQuery · `5392745507474339` useProfilePlusAddPermissionsSearchDataSourceQuery · `4722866874428654`/`23863457623296585` AdditionalProfilePlusCreationMutation · `6434758246628736` CometProfileSwitcherListQuery · `29569331136046912` CometProfileSwitchMutation · `7224925170868877`/`7469722579793405` PageCometLaunchpointInvites/LeftNav · `7859913807359194` CometFeedInlineComposerQuery

**账号质量/风控**
`5196344227155252` AccountQualityUserPagesWrapper_UserPageQuery · `7258496670911682`/`7991859720929941` AccountQualityHubAssetViewQuery · `24196151083363204`/`9283346345017350` AccountQualityHubAssetOwnerViewQuery · `7688080687969468` ReactivateProfileRootQuery · `6203641793029011`/`6365256943526229`/`9868446276528106` ReactivateProfileMutation · `10095573653859137` ProfileCometCategoryListUpdateMutation · `5475743752535480` useProfileCometCategoriesDataSourceQuery · `7975481309218162` ProfileTransparencyDialogQuery · `27313180958326608`/`8442293779224249` SettingsCategoryLayoutQuery

**加好友/拉黑（少量）**
`9088570061180773` FriendRequestSend · `7296875020421877` FriendRequestConfirm · `5247084515315799` FriendRequestCancel · `25467262782918901` FriendRequestDelete · `4420916318007844` OutgoingRequestsDialogPagination · `7114490868621087` OutgoingRequestsDialogQuery · `4843321999100134` FriendRequestsSectionPanelPagination · `4851458921570237` FriendRequestsRootQuery · `8571205822995372` ActionBlockUserMutation · `10025187057545734` BlockingSettingsBlockMutation · `5425356630905390` BlockingSettingsDialogQuery · `5479531322143212` useBlocklistTagsSaveMutation · `7875473219204044` ContentModerationBlocklistSectionQuery · `9878024445557087` useCometUSFToggleMutation · `8112427802181618` useCometUSFTagInputMutation

**二次验证/登录**
`7956533077718689` TwoStepVerificationRootQuery ★ · `7767429506681192` SendCodeMutation ★ · `7404767032917067` ValidateCodeMutation ★ · `4777020079089482` DeleteAccountMutation · `5233413693349794` useDeactivateMutation · `6390723504351289`/`7095483717166802` IntlLocaleSelectorTypeaheadSourceQuery · `7163385847088980` CometSearchBootstrapKeywordsDataSourceQuery · `8017986008265054` CometNotificationsRootQuery · `8122612501082434` CometNotificationsListPaginationQuery

**计费**
`9703820159706447` BillingHubTransactionsTableQuery · `6401661393282937` （`getFormattedDsl` 底包，无 friendly）· `6978437092189338` UseBIActorSpokeQueryQuery

**仅 doc_id、未配对 friendly（需二次确认）**：`24574248228829232`、`32061067960207573`、`5205066939546485`、`5329872773703511`、`5437070356383726`、`5664358410294804`、`7045373122221158`、`8746866475413837`、`23892262370416074`（本地字典已给语义）

> 完整机器可读清单：`_rea/web/docid-friendly.json`（104 条，含出现次数）。

---

# 第七部分 对 `d:\项目\meta资产管理` 的落地映射

## 7.1 卡点 1：像素伙伴查询 code 10 —— 根因与修法

**根因 1：`/{pixelId}/agencies` 这条边在像素对象上不存在。**
证据：整个 fbspider（本地 + 远端）**没有任何一处**对像素使用 `agencies`；`agencies` 只作为**广告账户**字段出现（`adlistUrl`/`adIdlistUrl`）。
正确读法见 §3.2.1，三个字段 + `.business({bm})` 修饰符。

**根因 2：`assigned_partners` 不加修饰符会返回空边。**
`fields=assigned_partners.limit(100).business({bm}){account_id,name}` —— `.business(bm)` 是"按该 BM 视角展开"的必需修饰。

**根因 3：发起分享用的是 OBJ1，不是 P1。**
`add_partner` 的 `variables.assetID` 必须是 `business_object_id`（§3.3 三种转换）。

### 可直接填进 `session-contracts.json` 的补丁

```jsonc
// reads.readShareEvidence —— 替换原 path:["{pixelId}"]
"readShareEvidence": {
  "channel": "browser-session", "operation": "readShareEvidence",
  "apiVersion": "v16.0", "method": "GET", "strategy": "graph",
  "token": "EAAB",
  "host": "https://adsmanager-graph.facebook.com",
  "path": ["{pixelId}"],
  "fields": [
    "assigned_users.limit(100).business({bmId}){account_id,name}",
    "assigned_partners.limit(100).business({bmId}){account_id,name}",
    "permissible_ad_accounts.limit(100).business({bmId}){account_id,name}"
  ],
  "query": { "suppress_http_code": "1", "locale": "en_US" },
  "notes": "禁止 /{pixelId}/agencies；limit=100 无分页"
}

// reads —— 新增：P1 → OBJ1
"resolveDatasetAsset": {
  "channel": "browser-session", "operation": "resolveDatasetAsset",
  "strategy": "graphql", "host": "https://business.facebook.com",
  "docId": "28567553616195545",
  "friendlyName": "BizKitSettingsAssetToAssetConnectionListContainerQuery",
  "method": "POST", "contentType": "application/x-www-form-urlencoded",
  "variables": { "businessID": "{bmId}", "fromAssetID": "{pixelId}",
                 "toAssetType": "AD_ACCOUNT", "searchTerm": null },
  "responsePath": "data.data.fromAsset",
  "successRule": "assetType==='EVENTS_DATASET_NEW' → obj1 = assetID||id ; assetType==='PIXEL' → 走 searchTerm 方案(§3.3②)",
  "token": "session", "sessionKeys": ["fb_dtsg","jazoest","lsd"]
}

// reads —— 新增：OBJ1 二次确认
"confirmDatasetAsset": {
  "channel": "browser-session", "operation": "confirmDatasetAsset",
  "strategy": "graphql", "host": "https://business.facebook.com",
  "docId": "27883096114632444", "friendlyName": "BizKitSettingsAssetStatusBannerQuery",
  "method": "POST", "variables": { "assetID": "{obj1}", "businessID": "{bmId}" },
  "responsePath": "data.business_object_rendered_in_ui",
  "successRule": "__typename==='OffsiteSignalContainerBusinessObject' && id===obj1 && String(primary_container_id)===String(pixelId)"
}

// writes.sharePixel —— 整条替换（旧 path:["{pixelId}","agencies"] 作废）
"sharePixel": {
  "channel": "browser-session", "operation": "sharePixel",
  "strategy": "graphql", "host": "https://business.facebook.com",
  "url": "https://business.facebook.com/api/graphql/?_callFlowletID=56651&_triggerFlowletID=56646",
  "docId": "27839253259098711",
  "friendlyName": "BizKitSettingsAddPartnerToAssetMutation",
  "method": "POST", "contentType": "application/x-www-form-urlencoded",
  "token": "session", "sessionKeys": ["fb_dtsg","jazoest","lsd"],
  "baseFields": ["__aaid","__usid","__a","__req","__hs","dpr","__ccg","__rev","__s","__hsi","__dyn","__csr","__comet_req","fb_dtsg","jazoest","lsd","__spin_r","__spin_b","__spin_t","server_timestamps","av","__user","__bid","fb_api_caller_class"],
  "variables": {
    "businessID": "{sourceBmId}",
    "assetID": "{obj1}",
    "surfaceParams": { "entry_point": "BIZWEB_SETTINGS_ASSETS_VIEW_DETAILS_HEADER",
                        "flow_source": "BIZ_WEB", "tab": "EVENTS_DATASET_AND_PIXEL" },
    "toBusinessID": "{targetBmId}",
    "taskIDs": ["187605565181235","430026361371672","858333324749217","213091122906638"],
    "shouldFetchPartnerName": false, "qplJoinID": null
  },
  "guard": "businessID !== toBusinessID；二者 ^[1-9]\\d*$；assetID ^[1-9]\\d*$",
  "responsePath": "data.data.business_settings_add_partner_to_asset_connection.results",
  "successRule": "无 errors[].error 且 results 不含 result_type==='FAILURE'"
}
```

**已确认可用、不必改的**：`readAssignmentRelation`（doc `28567553616195545`），你们已经填对了。

## 7.2 卡点 2：B 端待接收/接受邀请 code 10 —— 根因与修法

**根因 1：`/{bmId}/received_requests` 不是可用边。**
fbspider 从不使用它。待处理邀请的两种正规读法：

```jsonc
// A) GraphQL 人员+邀请表（推荐，唯一稳定入口）
"listPendingAgreements": {
  "channel": "browser-session", "operation": "listPendingAgreements",
  "strategy": "graphql", "host": "https://business.facebook.com",
  "url": "https://business.facebook.com/api/graphql/?_callFlowletID=0&_triggerFlowletID=17819&qpl_active_e2e_trace_ids=",
  "docId": "26929347616691112", "friendlyName": "BizKitSettingsPeopleTableListPaginationQuery",
  "method": "POST", "token": "session", "sessionKeys": ["fb_dtsg","jazoest","lsd"],
  "extraFields": { "__crn": "comet.bizweb.BusinessCometBizSuiteSettingsBusinessUsersRoute" },
  "variables": {
    "asset_types": null, "businessAccessType": [], "businessAccountTypes": [],
    "businessUserStatusType": [], "cursor": "", "first": 20, "isUnifiedSettings": true,
    "orderBy": "MOST_RECENTLY_CREATED", "permissions": [], "searchTerm": "",
    "shouldUseNewEmptyState": false, "id": "{bmId}",
    "__relay_internal__pv__BizKitSettingsPeopleEmptyStaterelayprovider": false
  },
  "responsePath": "data.data.business.business_users_and_invitations.edges",
  "fallbackPaths": ["data.data.node.business_users_and_invitations.edges", "data.edges"]
}

// B) 邀请链接页解析（有 token 时最省事，且能拿到 businessID/inviteID）
"readInvitationPage": {
  "channel": "browser-session", "operation": "readInvitationPage",
  "strategy": "html", "method": "GET", "credentials": "include",
  "url": "https://business.facebook.com/invitation/?token={token}",
  "anchors": {
    "CurrentUserInitialData": "数组记录，取 USER_ID 校验登录账号",
    "BusinessInvitationPageView.react": "取 businessID/businessName/inviteID/token/inviteeEmail/requestStatus(4=过期)/shouldShowEmailVerificationModal",
    "BusinessToolsF3UnifiedLoginPageView.react": "isFromInvitationFlow!==true → 未登录，先登录"
  }
}
```

**根因 2：接受邀请的凭证不是 EAAG，端点不是 business.facebook.com。**

```jsonc
"acceptAgreement": {
  "channel": "browser-session", "operation": "acceptAgreement",
  "strategy": "bridge-graphql", "host": "https://b-graph.facebook.com",
  "url": "https://b-graph.facebook.com/graphql?locale=en_US",
  "docId": "6857625997606127", "method": "POST",
  "contentType": "application/x-www-form-urlencoded", "credentials": "include",
  "token": "EAAB", "tokenPlacement": "body",           // 关键：access_token 放 body
  "body": {
    "access_token": "{EAAB}",
    "doc_id": "6857625997606127",
    "variables": {
      "input": {
        "first_name": "{名}", "last_name": "{姓}",
        "user_preferred_business_email": "{邮箱}",
        "invitation_token": "{token}",
        "receive_marketing_messages": false
      }
    }
  },
  "noSessionKeys": true,                                // 不需要 fb_dtsg/lsd/__*
  "successRule": "HTTP<400 && data.errors 空 && data.extensions.is_final!==false && data.data.bizapp_accept_invitation.error===null && (success||accepted||含 invitation_token)",
  "alreadyMemberRule": "唯一错误 code===1690221 && api_error_code===104004",
  "unknownRule": "其余一律视为 unknown，禁止重复提交"
}
```

**根因 3：EAAG 在 fbspider 的写路径里基本不用。**
`getEAAGToken()` 只有两个消费点：`prepareFacebookWhatsAppCreationRequest`（读 BM 设置页/`business_locations` 抓 `EAAG…`）与 `getEAAGToken` 自身缓存。你们 config 里给 `sharePixel`/`acceptAgreement`/`listPendingAgreements` 全配 `EAAG` 是主要误配来源。**建议：把这三条改为 `EAAB` 或 `session`。**

## 7.3 `assignPixel` 的补丁（本来对，但要补幂等与验证）

```jsonc
"assignPixel": {
  "channel": "browser-session", "operation": "assignPixel",
  "strategy": "graph", "host": "https://graph.facebook.com",
  "apiVersion": "v25.0", "method": "POST", "token": "EAAB",
  "path": ["{pixelId}", "shared_accounts"],
  "contentType": "application/x-www-form-urlencoded",
  "body": { "business": "{sourceBmId}", "account_id": "{adAccountIdNoActPrefix}" },
  "precheck": [
    "GET /v25.0/act_{accountId}?fields=id,account_id → id===account_id",
    "GET /v25.0/act_{accountId}/adspixels?fields=id&limit=100 → 已含 pixelId 则 skip",
    "GET /v25.0/{pixelId}/shared_accounts?fields=id,account_id&limit=100&business={sourceBmId} → 已含则 skip"
  ],
  "verify": "回读 shared_accounts（轮询 2~3 次收敛），account_id 出现才算成功",
  "repair": { "docId": "26864782103106185", "friendlyName": "BizKitSettingsBulkAddAssetToAssetConnectionMutation",
              "variables": { "businessID": "{sourceBmId}", "fromAssetID": "{obj1}",
                             "toAssetIDs": ["{accountAssetId}"], "connectedAssetTypes": ["AD_ACCOUNT"] } }
}
```

## 7.4 `listPixels` 的补丁

```jsonc
"listPixels": {
  // 方案 A（快，但只有 owned，且 limit 1 是原版的坑）
  "strategy": "graph", "token": "EAAB", "apiVersion": "v16.0",
  "host": "https://adsmanager-graph.facebook.com",
  "path": ["me", "businesses"],
  "query": { "fields": "owner,id,owned_pixels.limit(500){id,name,status}", "limit": "100" },
  // 方案 B（推荐：能拿到 OBJ1、合作方共享的数据集、requires_acceptance 状态）
  "strategyB": { "docId": "24040566188906095",
                 "friendlyName": "BizKitSettingsBusinessAssetsListPaginationQuery",
                 "variables": { "assetFilters": null, "assetTypes": ["EVENTS_DATASET_NEW","PIXEL"],
                                "businessID": "{bmId}", "count": 100, "cursor": "",
                                "globalFilters": null, "orderBy": null, "searchTerm": "",
                                "shouldCountAdmin": false, "id": "{bmId}" } }
}
```

> 注意 `owned_pixels` **不含**别人分享给你的像素；只要这份清单做去重/对比，就会永远"少一半"。方案 B 才完整。

## 7.5 五个必须写进代码的"坑"

1. **占位符解析失败会注入字面量 `"undefined"`**（`background.pretty.js:4982 String(values.get(key))`）。我们自己实现时必须抛错，否则会把 `fb_dtsg=undefined` 发上去。
2. **`jazoest` 永远现算**，不要信页面（`background.pretty.js:4973`）。
3. **`x-fb-lsd` 头必须等于 body 里的 `lsd`**（`:4993`）；缺这个头 BizKit 会回空 200。
4. **`__crn` 必须与 `doc_id` 配套**。同一个 mutation 在不同页面（`…EventsDatasetRoute` / `…EventsDatasetV2Route` / `…BMPartnersRoute` / `…BusinessUsersRoute`）下 `__crn` 不同，写错就是 1357031。
5. **`fb_api_req_friendly_name` 与 `doc_id` 双校验**。远端一处代码里 `9683968218327721` 的 friendly 被写成了 `BusinessToolsAssignUserToAssetModalMutation`（`index.d1ca5a22.pretty.js:24995`），说明服务端**只认 doc_id**，friendly 只是日志字段——但我们的日志要按 friendly 归类，别被这个复制错误带偏。

## 7.6 V2 规格输入（可直接开票）

| V2 能力 | 契约来源 | 关键 doc_id |
|---|---|---|
| BM 人员全量 + 邀请状态 | §5.2.1 | `26929347616691112` |
| BM 邀请（批量、含权限预设） | §5.3.1 | 无（Graph batch `/business_users`） |
| B 端接受邀请 | §5.4.3 | `6857625997606127`（b-graph） |
| 像素↔合作方分享 | §3.4.2 | `27839253259098711` |
| 像素↔广告账户分配/解绑 | §3.5.1 / §3.6.1 | `26864782103106185` / `23922031614068524` |
| 像素↔人员授权 | §3.4.3 | `8519783498080407` |
| 主页管理员增删 | §4.2 | 无（Graph `assigned_users`） |
| ProfilePlus 授权（新版主页） | §4.3 | `5707097792725637` |
| 主页权限重验（密码） | §4.4 | `24066063156313418` |
| BM 创建/改名/删/广告账户 | §5.6 | `7780408488685584` / `7893672220672612` / `25722797610721024` / `6547144472027848` |
| BM 计费闸门（可选，若要商业化） | §5.7 | — |

---

# 第八部分 复现与验证

## 8.1 复现步骤（已在本机跑通）

```powershell
# 1) 反混淆（本地扩展）
node _rea\beautify.mjs `
  "fbspider-3.4\fbspider-3.4\background.js" "fbspider-3.4\fbspider-3.4\content\content-main.js" `
  "fbspider-3.4\fbspider-3.4\content\content-script.js" "fbspider-3.4\fbspider-3.4\content\content-switcher.js" `
  "fbspider-3.4\fbspider-3.4\content\content-right-tools.js" "fbspider-3.4\fbspider-3.4\content\content-material.js" `
  "fbspider-3.4\fbspider-3.4\inject\material-hook.js" "fbspider-3.4\fbspider-3.4\popup.js" `
  _rea\pretty

# 2) 解密 fbconfig（24 条 URL）
node _rea\decode_fbconfig.mjs        # → _rea\fbconfig.json

# 3) 拉远端 bundle + 反混淆
#    入口 index.d1ca5a22.js，108 个 chunk 全量下载到 _rea\web\assets
node _rea\beautify.mjs (全部 chunk) _rea\web\pretty

# 4) doc_id ↔ friendly 配对
node _rea\web\pairs.mjs _rea\web\index.d1ca5a22.js   # → _rea\web\docid-friendly.json
```

## 8.2 最小验证清单（每条都可单独跑）

| # | 验证 | 期望 |
|---|---|---|
| V1 | `GET /v16.0/{P1}?fields=assigned_partners.limit(100).business({bm}){account_id,name}&access_token={EAAB}` | 有 `data` 数组；去掉 `.business()` 后变空 → 证明修饰符必需 |
| V2 | `POST /api/graphql/` + doc `28567553616195545`（variables 见 §3.3①） | `data.data.fromAsset.assetType` 有值 |
| V3 | `POST /api/graphql/` + doc `27883096114632444` | `primary_container_id === P1` → 拿到 OBJ1 |
| V4 | `POST /api/graphql/` + doc `27839253259098711`（×2 相同 BM） | 本地 `TypeError` 前置拦截（不发出） |
| V5 | 同上，正常参数 | `results[]` 无 `FAILURE`；随后 `assigned_partners` 出现该 BM |
| V6 | `POST /v25.0/{P1}/shared_accounts`（body: business, account_id） | 200；回读 `shared_accounts` 出现该账户 |
| V7 | `POST b-graph.facebook.com/graphql` + doc `6857625997606127` | `bizapp_accept_invitation.error === null` |
| V8 | 同 V7 重复提交 | `code 1690221 / api_error_code 104004` → 判 `already_member` |
| V9 | `POST /api/graphql/` + doc `26929347616691112` | `business_users_and_invitations.edges` 含 PENDING |
| V10 | `POST www.facebook.com/api/graphql/` + doc `3920167502944037` | `data.data.isRestricted` 为 `"true"`/`"false"` |

## 8.3 已知未覆盖（诚实边界）

1. **`content-right-tools.js` 未注册**，且无动态注入点 → 3.4 运行时不加载，未做逐函数语义拆解。
2. **远端 9 个 `doc_id` 未配到 friendly**（§6.2 末尾列出），需在用的时候按响应结构反推。
3. **远端 `getBusinessList` 的 URL 构造器 `ZR/GR/HR/JR` 在别的 chunk** 未定位到；但本地 `getBmuserListUrl` 与远端 `PR()` 已覆盖同一语义。
4. **BM 邀请"链接模式"**（`w.value.mode==="links"`）走的是 `vt(N)`，其请求构造在 `index.ae014494` 下游未展开；只用 §5.3.1 的 Graph batch 即可完成邀请。
5. 浏览器「fb蓝标」配置的实时标签页**未通过 CDP 接入**（本机 Chrome 未开 `--remote-debugging-port`，`9222/9223/9333/9444` 全部超时），因此远端契约取自**线上 bundle 原文**（构建号 `20261127-manual-invoice-f9ac1ab`），而非页面运行时抓包。

---

# 附录 A：关键源码坐标（可直接跳读）

| 主题 | 文件:行 |
|---|---|
| `fbconfig` 字典 | `background.pretty.js:651-653` |
| `decodeData/encodeData` | `:978-986` |
| `fetchDataAndResponseEaai` | `:987-1024` |
| `refreshEAAIToken` | `:1025-1050` |
| `getPageTokens` | `:1149-1167` |
| `getCookies` | `:1453-1465` |
| `removePixelCommon` | `:1466-1497` |
| `getEAABToken` | `:1506-1549` |
| `getEAAGToken` | `:1568-1585` |
| `fetchBMType` / `fetchIsRestricted` | `:1674-1693` |
| `getBmuserList` / `getBmInfoList` | `:1694-1726` |
| `getPixelUser` + 三查询 | `:1788-1808` |
| `getPageInfo` | `:1809-1813` |
| `getFormattedDsl` | `:1782-1787` |
| `Module 159` DTSG/LSD/jazoest | `:1890-1982` |
| `Module 586` `readAdsManagerToken` | `:1984-2104` |
| `Module 558` session/`readBusinessJoinToken` | `:2105-2290` |
| `Module 99` `readFacebookPageSession` | `:2291-2522` |
| `Module 709` material | `:2523-3563` |
| `Module 373` `isFullBmInviteLog` | `:3564-3604` |
| `resolveTemplateValue` | `:4544-4558` |
| 密码公钥抓取 | `:4665-4695` |
| `encryptFacebookPassword` | `:4704-4741` |
| `prepareFacebookRequest` | `:4891-4996` |
| `classifyExtensionBmRequest` + 字典 | `:5498-5552` |
| `guardFor` (计费) | `:5553-5600` |
| DNR `syncDeclarativeRules` | `:5756-5802` |
| action 分发（getData/getHidde/…） | `:5810-6221` |
| `executeScript` 全流水线 | `:6222-6398` |
| 密码哨兵拦截 | `:6294-6321` |
| 远端 `EXECUTE_SCRIPT` 发送器 | `index.d1ca5a22.pretty.js:13571` |
| 远端基座 `Se` / `qt` / `X` | `:24551` / `:13571` / `:13546` |
| 远端像素模块（OBJ1/分享/分配/解绑） | `:24122-24540`（`wc/IP/SP/EP/DP/AP`） |
| 远端像素 API 方法表 | `:24800-25120` |
| 远端 BM 大类（people/invite/restrict/type/remove） | `:22940-23010` |
| 远端 BM 邀请 builder `jR` | `:22481-22500` |
| 远端接受邀请 `FR/_m` | `:22411-22448` |
| 远端 BM 创建/改名/加账户/建账户/删 BM | `:20606-21060` |
| 远端 ProfilePlus reauth `Ef` + 基座 `W` | `:15903-15927` |
| 远端主页 token/roles/assigned_users | `:15954-16005` |
| 远端 ProfilePlus 授权族 | `:16110-16720` |
| 远端 BM 计费客户端 `Ce` + `/api/bm/billing/*` | `BmEditIcon.34d20556.pretty.js:100-330` |
| 远端分类器副本（与本地逐字同构） | `BmEditIcon.34d20556.pretty.js:42-99` |

# 附录 B：产物清单

```
_rea/
├── beautify.mjs                 反混淆器（字符串/模板/正则/注释状态机）
├── decode_fbconfig.mjs          fbconfig 解码器
├── fbconfig.json                24 条解密 URL
├── pretty/                      本地 8 个脚本的反混淆结果
└── web/
    ├── index.d1ca5a22.js        远端入口（1.05MB）
    ├── assets/*.js              远端 107 个 chunk
    ├── pretty/                  远端反混淆结果（108 个）
    ├── pairs.mjs                doc_id↔friendly 配对器
    └── docid-friendly.json      104 条机器可读对照
```
