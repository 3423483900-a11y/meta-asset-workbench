# Wave 8.7 Re-Test 1b 密码加密根因与被动 CDP 监控报告

> 采集时间：2026-12-03（窗口 B `127.0.0.1:9223`）  
> 脱敏声明：全文已剔除所有真实数字 ID（保留 GraphQL `doc_id`、HTTP/Meta 错误码、密钥 `keyId` 与计数）、真实邮箱、真实姓名、真实主页名称、Cookie、Token、`fb_dtsg`、`lsd`、密码明文及密码信封字面量。

---

## 一、5 步端到端监控判定表

| 阶段 / 步骤 | 操作 / `friendlyName` | `doc_id` / 端点 | HTTP 状态 | 脱敏核心响应与判据 | 判定 |
| --- | --- | --- | --- | --- | --- |
| 前置读取 | `listPages` | `adsmanager-graph.facebook.com` | `200` | 返回 `13` 项，`errors: []` | `PASS` |
| 前置读取 | `AccountQualityUserPagesWrapper_UserPageQuery` | `25017863421168325` | `200` | `dataKeys: ["userData"]`，`errors: []` | `PASS` |
| **Step 2** | 受权人解析（`useProfilePlusAddPermissionsSearchDataSourceQuery`） | `9673725249401044` | `200` | `dataKeys: ["profile_plus_user_search"]`，`searchResultCount: 1`，`errors: []` | `PASS` |
| **Step 3a** | 切主页身份（`switchPageProfile` / `CometProfileSwitchMutation`） | `29569331136046912` | `200` | `dataKeys: ["profile_switcher_comet_login"]`，`hasSwitchedId: true`，`errors: []`；随后自动完成 `/ajax/bootloader-endpoint/` `fb_dtsg` 刷新（HTTP `200`） | `PASS` |
| **Step 3b** | 密码重验前置查询（`ProfilePlusReauthPasswordStepQuery`） | `23900760922861576` | `200` | `dataKeys: ["viewer"]`，`errors: []` | `PASS` |
| **Step 1** | 公钥获取（`GET https://www.facebook.com/login/`） | `www.facebook.com/login/` | `200` | `hasCaaPubkey: true`，`keyId: 26` | `PASS` |
| **Step 3c** | 密码重验提交（`reauthPagePassword` / `ProfilePlusMarkReauthedMutation`） | `24066063156313418` | `200` | `hasPasswordField: true`，`envelopeVersion: 5`；`reauthIsSuccessful: null`，`errors: [{ code: 2779004, api_error_code: 418, summary: "登录出错" }]` | **`FAIL`** |
| **Step 4** | 发起个人主页授权（`invitePagePersonalAdmin`） | `28337766255905652` | — | 因 Step 3c 熔断暂停，请求未发出，无残留邀请 | `SKIPPED` |
| **Step 5** | 管理员名册回查与撤销 | `29139951252361418` | — | 前置授权未发出，未进入回查与撤销 | `SKIPPED` |

---

## 二、UI 观测与异常统计

- **操作记录抽屉**：正确展示「主页批量授权」批次卡片（状态 `已暂停`，进度 `已判定 0 / 1 项`，条目 `未提交`），准确透出脱敏错误 `平台拒绝了该项操作（code 2779004：登录出错）（reauthPagePassword · response · HTTP 200）`，零字面量 `"null"`。
- **控制台异常**：全程 `Runtime.exceptionThrown` 捕获 `0` 条异常。

---

## 三、失败根因与本地零网络向量交叉验证

1. **精准代码定位**：
   - `extension/transports/password-envelope.mjs:10`：`const MASK_130 = (1n << 130n) - 1n;`
   - `extension/transports/password-envelope.mjs:345`（`poly1305Tag`）：`acc = ((acc + n) * r) % MASK_130;`
   - RFC 8439 / NaCl `crypto_box_seal` 协议规定的 Poly1305 素数模数为 **$2^{130} - 5$**（`(1n << 130n) - 5n`），而非 $2^{130} - 1$。
   - 既有单测 `tests/page-transport-and-crypto.test.mjs:213-214` 的 `decryptPwdBrowserEnvelope` 跳过了 `sealed.subarray(32, 48)` 的 16 字节 Poly1305 认证标签校验，导致单测未能拦截该缺陷。
2. **本地零网络 RFC 向量核验结果**：
   - `x25519`（RFC 7748）、`blake2b`（Node OpenSSL `blake2b512`）、`hsalsa20 + salsa20Block + AES-256-GCM` 均通过；
   - RFC 8439 Section 2.5.2 Poly1305 向量（`a8061dc1305136c6c22b8baf0c0127a9`）：使用 `(1n << 130n) - 5n` 匹配成功（`true`），使用当前 `(1n << 130n) - 1n` 失配（`false`）。

---

## 四、安全与清理核验

- 全程 0 次读取 `<input type="password">` DOM、0 原始 `postData` / 密码信封落盘、0 广告账户操作；
- 临时监控目录已永久删除，仓库源码零修改；`node scripts/check.mjs --static-only` 通过（`exit=0`，5/5 项 `PASS`，`findings: 0`）。
