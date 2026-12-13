# Wave 9B Stage 1：窗口 B 原生 `2136001`（6 位验证码校验）脱敏契约归档

> 采集时间：2026-12-03（窗口 B `127.0.0.1:9223`）  
> 脱敏声明：全文已剔除所有真实数字 ID（保留 GraphQL `doc_id`、HTTP/Meta 错误码、密钥 `key_id` 与计数）、真实邮箱（掩码保留 `{masked_email}`）、真实姓名、Cookie、Token、`fb_dtsg`、`lsd`、验证码明文与 `encrypted_context` 原文。

---

## 一、核心架构结论

1. **100% 纯标准 GraphQL（零 Bloks）**：`2136001` 验证弹窗初始化、发码/重发、提交 6 位码校验与原样重试授权均走 `POST https://www.facebook.com/api/graphql/`（`RelayModern`），`isBloks: false`。
2. **主页批量授权与 BM 增加主页共用同一套 2FA 契约**：对照 `.scratch/bm-add-page/contracts.md`，两者在触发 `2136001` 后均走以下 3 个完全相同的 GraphQL `doc_id`：
   - 初始化与默认渠道读取：`TwoStepVerificationRootQuery`（`26677319665197312`）
   - 发送/重发验证码：`useTwoStepVerificationSendCodeMutation`（`27297512486584094`）
   - 提交 6 位码校验：`useTwoFactorLoginValidateCodeMutation`（`29046425138349150`）
3. **验证通过后服务端标记放行**：`useTwoFactorLoginValidateCodeMutation` 返回 `is_code_valid: true` 后，原生直接原样重发 `ProfilePlusCoreAppAdminInviteMutation`（`28337766255905652`，不附加额外 2FA 参数），返回 `is_invite_sent: true`。
4. **Stage 1b 待补抓缺口**：本轮窗口 B 账号仅绑定 `EMAIL` 渠道（`xfb_two_step_verification_can_try_another_way: false`），尚未捕获「多验证方式列表查询 + 切换至 2FA 认证器（TOTP）」对应的 GraphQL `doc_id` / 渠道枚举值，以及 `shared_prefs_data` 传 `null` / 空值的兼容性。

---

## 二、已验活脱敏契约骨架

### 1. `2136001` 初始错误载荷
- `errors[0].code: 2136001`，`api_error_code: 200`，`summary: "安全操作"`
- `errors[0].description`（JSON 对象）：含 `challenge_type: "reauth"`、`account_id: "{uid}"`、`encrypted_context`（694 字节）、`sensitive_action: "page_admin_create_invite"`。

### 2. 初始化与渠道读取：`TwoStepVerificationRootQuery`（`26677319665197312`）
- **入参**：
  ```json
  {
    "doesRequireTwoFacData": true,
    "encryptedContext": "@encrypted_context@",
    "isLoginChallenges": false,
    "isPreAuthentication": false
  }
  ```
- **响应关键字段**：
  - `data.xfb_two_factor_login_default_method.method.{method, method_representation, method_screen_content, method_picker_content}`（本轮 `method: "EMAIL"`）；
  - `data.xfb_two_step_verification_can_try_another_way`（`false`）；
  - `data.xfb_two_step_verification_send_rate_limit_cooldown.rate_limits[]`（`[{ "challenge": "EMAIL", "cooldown_seconds": 10 }]`）。

### 3. 发码 / 重发：`useTwoStepVerificationSendCodeMutation`（`27297512486584094`）
- **入参**：`{ "encryptedContext": "@encrypted_context@", "challenge": "EMAIL", "maskedContactPoint": "{masked_email}" }`
- **响应**：`data.xfb_two_step_verification_send_notification.{ is_success: true, error_message: null }`

### 4. 提交 6 位码校验：`useTwoFactorLoginValidateCodeMutation`（`29046425138349150`）
- **入参**：
  ```json
  {
    "code": { "sensitive_string_value": "@redacted_2fa_code@" },
    "method": "EMAIL",
    "flow": "SECURED_ACTION",
    "encryptedContext": "@encrypted_context@",
    "maskedContactPoint": "{masked_email}",
    "next_uri": null,
    "shared_prefs_data": "@opaque_shared_prefs@",
    "trust_this_device": null,
    "logging_data": null
  }
  ```
- **响应**：`data.xfb_two_factor_login_validate_code.{ is_code_valid: true, error_message: null, next: null, trusted_device_nonce: null, user_id: null }`

---

## 三、安全与门禁确认

- 全程 0 主动写操作、0 广告账户操作、0 密码/验证码原文落盘、0 `Runtime.exceptionThrown`；
- 静态门禁 `node scripts/check.mjs --static-only` 通过（`exit=0`，5/5 项 `PASS`，`findings: 0`）。
