# Wave 9B Stage 1 + Stage 1b：`2136001` 安全验证（邮箱 6 位码闭环 + 多验证方式切换）联合脱敏契约归档

> 采集时间：2026-12-03（Stage 1 窗口 B `127.0.0.1:9223` · Stage 1b 窗口 A `127.0.0.1:9222`）  
> 脱敏声明：全文已剔除所有真实数字 UID / Page ID / BM ID（仅保留 GraphQL `doc_id`、HTTP/Meta 状态码、密钥 `key_id` 与字节计数）、真实邮箱（掩码保留 `{masked_email}`）、真实手机号（保留 `<REDACTED_PHONE>`）、真实姓名、Cookie、Token、`fb_dtsg`、`lsd`、验证码明文与 `encrypted_context` 原文。

---

## 一、总体架构结论

1. **协议形态（Bloks vs GraphQL）**：
   - **`2136001`（`SECURED_ACTION`）全流程 100% 为标准 `RelayModern` GraphQL（`POST https://www.facebook.com/api/graphql/` 与 `POST https://business.facebook.com/api/graphql/`），零动态 Bloks（`isBloks: false`）**。
   - 个人公共主页批量授权（`www.facebook.com/api/graphql/`）与 BM 增加主页（`business.facebook.com/api/graphql/`）**共用同一套 4 项验证契约**，无需解析动态 Bloks 节点树。
2. **两轮实测渠道覆盖对比**：
   - **Stage 1（窗口 B `127.0.0.1:9223`）**：完整跑通 **邮箱 6 位验证码（`EMAIL`）全闭环**（触发 `2136001` → `TwoStepVerificationRootQuery` 读取 `EMAIL` 渠道 → `useTwoStepVerificationSendCodeMutation` 自动/冷却重发 → `useTwoFactorLoginValidateCodeMutation` 返回 `is_code_valid: true` → 原样重发 `ProfilePlusCoreAppAdminInviteMutation` 返回 `is_invite_sent: true`）。窗口 B 返回 `xfb_two_step_verification_can_try_another_way: false`（`cooldown_seconds: 10`）。
   - **Stage 1b（窗口 A `127.0.0.1:9222`）**：完整捕获 **多验证方式弹窗列表查询**（`TwoStepVerificationChallengePickerDialogQuery`，`can_try_another_way: true`），下发渠道为 **`PASSKEY`（默认）**、**`WHATSAPP`**、**`SMS`**。
   - **重要现网实证（关于 TOTP 认证器）**：窗口 A 在 Accounts Center 设置查询（`FXAccountsCenterTwoFactorSettingsDialogQuery` `38191003250546188`）中已明确开启 TOTP（`is_totp_enabled: true`），但在两类 `2136001` 敏感操作（`page_admin_create_invite` 与 `two_factor_enable`）中，Meta 服务端下发的可选渠道均**未包含 TOTP**（`NOT_TRIGGERED_ON_THIS_ACCOUNT`）。授权主页最直接触发的是 **邮箱验证码（`EMAIL`）及其他验证码方式（`WHATSAPP` / `SMS`）**。
3. **Passkey 跨源边界**：
   - `PASSKEY` 的 WebAuthn `rp.id` 为 `"accounts.meta.com"`，浏览器同源限制使扩展（`chrome-extension://`）无法代执行 Passkey 断言；当默认渠道为 `PASSKEY` 且 `can_try_another_way === true` 时，插件应拉取多方式列表并引导选择验证码类渠道；无可用验证码渠道或拉取列表失败时，严格 fail-closed 降级至 Meta 原生页。

---

## 二、全链路 GraphQL 契约总览表

| 阶段 | `friendlyName` | `doc_id` | 端点与方法 | 实测来源 | 核心脱敏结论 |
|---|---|---|---|---|---|
| Step A · 触发挑战 | `ProfilePlusCoreAppAdminInviteMutation` | `28337766255905652` | `POST /api/graphql/` | Stage 1 + 1b | 返回 `errors[0].code: 2136001`，`data.profile_plus_core_admin_invite: null`，`description` 含 `encrypted_context`（`len=694~696`） |
| Step B1 · 初始化渠道 | `TwoStepVerificationRootQuery` | `26677319665197312` | `POST /api/graphql/` | Stage 1 + 1b | 返回默认渠道、`can_try_another_way`、`rate_limits`、动态公钥 `key_id`（`26 → 27` 轮换） |
| Step B2 · 多方式列表 | `TwoStepVerificationChallengePickerDialogQuery` | `29241240255499179`（前一日 `28440183875604758`） | `POST /api/graphql/` | Stage 1b | `can_try_another_way: true` 时拉取全部可选渠道与联系点明细（存在 `doc_id` 轮换特性） |
| Step B3 · 发送/重发码 | `useTwoStepVerificationSendCodeMutation` | `27297512486584094` | `POST /api/graphql/` | Stage 1 | 首次自动发码 + 冷却后手动重发，`is_success: true` |
| Step C · 切至 TOTP | — | — | — | 未触发 | `NOT_TRIGGERED_ON_THIS_ACCOUNT`（两账号在 `2136001` 下均未下发 TOTP） |
| Step D · 校验 6 位码 | `useTwoFactorLoginValidateCodeMutation` | `29046425138349150` | `POST /api/graphql/` | Stage 1 | `method: "EMAIL"`, `flow: "SECURED_ACTION"`, `code.sensitive_string_value` → `is_code_valid: true` |
| Step D' · Passkey 断言（参考） | `usePasskeyAuthOptionsQuery` / `TwoFactorLoginMethodPasskeyFooterAssertionMutation` | `28164582826546778` / `40957093527215268` | `POST /api/graphql/` | Stage 1b | WebAuthn `rp.id: "accounts.meta.com"`，扩展跨源不可代签，仅作原生降级参考 |
| Step E · 原样重试授权 | `ProfilePlusCoreAppAdminInviteMutation` | `28337766255905652` | `POST /api/graphql/` | Stage 1 | **原样重发**（无任何额外 2FA 参数），凭服务端会话标记直接返回 `is_invite_sent: true` |

---

## 三、逐接口脱敏请求 `variables` 与响应骨架

### 1. Step A · 触发 `2136001` 初始载荷
- **`friendlyName`**：`ProfilePlusCoreAppAdminInviteMutation` · **`doc_id`**：`28337766255905652`
- **请求 `variables`**：
  ```json
  {
    "input": {
      "additional_profile_id": "{page_profile_id}",
      "admin_id": "{target_uid}",
      "grant_full_control": true,
      "actor_id": "{page_profile_id}",
      "client_mutation_id": "2"
    },
    "scale": 2
  }
  ```
- **响应 `errors[0]`（HTTP `200`，`data.profile_plus_core_admin_invite: null`）**：
  ```json
  {
    "code": 2136001,
    "api_error_code": 200,
    "severity": "CRITICAL",
    "summary": "安全操作",
    "description": {
      "challenge_type": "reauth",
      "account_id": "{uid}",
      "encrypted_context": "<REDACTED_CTX:len=694>",
      "sensitive_action": "page_admin_create_invite",
      "use_xfac": false,
      "retry_before_passkey_upsell": true,
      "account_type": 0
    },
    "is_silent": false,
    "is_transient": false,
    "is_not_critical": true,
    "requires_reauth": false,
    "allow_user_retry": false,
    "path": ["profile_plus_core_admin_invite"]
  }
  ```

### 2. Step B1 · 初始化渠道与切换能力：`TwoStepVerificationRootQuery`（`26677319665197312`）
- **请求 `variables`**：
  ```json
  {
    "doesRequireTwoFacData": true,
    "encryptedContext": "<REDACTED_CTX:len=694>",
    "isLoginChallenges": false,
    "isPreAuthentication": false
  }
  ```
- **响应骨架（合并对比 Stage 1 单邮箱 vs Stage 1b 多方式）**：
  ```json
  {
    "data": {
      "xfb_two_factor_login_default_method": {
        "method": {
          "method": "EMAIL | PASSKEY",
          "method_representation": "{masked_email} | null",
          "method_screen_content": {
            "heading": "...",
            "subheading": ["..."],
            "subsection_body": "...",
            "subsection_heading": "待批准"
          },
          "method_picker_content": {
            "heading": "邮箱 | 通行密钥",
            "subheading": "..."
          },
          "method_screen_image_uri": "null | <REDACTED_URL>"
        }
      },
      "xfb_two_factor_login_content": {
        "eyebrow_header_string": "{person_name} • Facebook",
        "code_should_only_contain_digits": "验证码应只包含数字。",
        "code_too_long": "你输入的符号太多。验证码应包含 6 位数。",
        "trust_device_checkbox_title": "信任这台设备，今后跳过此步。",
        "resend_code_link": "获取新验证码"
      },
      "xfb_two_step_verification_can_try_another_way": "false (窗口B) | true (窗口A)",
      "xfb_two_step_verification_send_rate_limit_cooldown": {
        "rate_limits": [
          { "challenge": "EMAIL", "cooldown_seconds": 10 },
          { "challenge": "PASSKEY", "cooldown_seconds": 0 },
          { "challenge": "WHATSAPP", "cooldown_seconds": 10 },
          { "challenge": "SMS", "cooldown_seconds": 180 }
        ]
      },
      "xfb_two_step_verification_skip_remember_browser": false,
      "xfb_show_trust_device_experience": {
        "show_experience": false,
        "checkbox_default_checked": null
      },
      "public_key_and_id_for_encryption": {
        "public_key": "<64-hex-pubkey>",
        "key_id": 27
      },
      "xfb_two_step_verification_authentication_passkey_options": {
        "challenge": "<OPAQUE_STR:len=104>",
        "user_verification": "preferred",
        "rp": { "id": "accounts.meta.com" },
        "allow_credentials": [{ "id": "<OPAQUE_STR>", "type": "public-key" }]
      }
    },
    "errors": []
  }
  ```

### 3. Step B2 · 「选择其他验证方式」列表：`TwoStepVerificationChallengePickerDialogQuery`（`29241240255499179`）
- **轮换记录**：前一日捕获为 `28440183875604758`，次日新增 `hide_disabled_methods: false` 并轮换为 `29241240255499179`。外置配置须支持失败时安全降级原生页。
- **请求 `variables`**：
  ```json
  {
    "encryptedContext": "<REDACTED_CTX:len=696>"
  }
  ```
- **响应骨架**：
  ```json
  {
    "data": {
      "xfb_two_factor_login_methods": {
        "hide_disabled_methods": false,
        "methods": [
          {
            "method": "PASSKEY",
            "method_representation": null,
            "method_screen_content": { "heading": "...", "subheading": ["..."] },
            "method_picker_content": { "heading": "通行密钥", "subheading": "..." },
            "method_screen_image_uri": "<REDACTED_URL>",
            "is_disabled": false,
            "disabled_reason": null
          },
          {
            "method": "WHATSAPP",
            "method_representation": "<REDACTED_PHONE>",
            "method_screen_content": { "heading": "查收 WhatsApp 消息", "subheading": ["..."] },
            "method_picker_content": { "heading": "WhatsApp", "subheading": "..." },
            "method_screen_image_uri": null,
            "is_disabled": false,
            "disabled_reason": null
          },
          {
            "method": "SMS",
            "method_representation": "<REDACTED_PHONE>",
            "method_screen_content": { "heading": "请查收短信", "subheading": ["..."] },
            "method_picker_content": { "heading": "短信", "subheading": "..." },
            "method_screen_image_uri": null,
            "is_disabled": false,
            "disabled_reason": null
          }
        ]
      },
      "xfb_two_step_verification_challenge_contact_points": {
        "contact_points": [
          { "challenge": "PASSKEY", "contact_points": [] },
          {
            "challenge": "WHATSAPP",
            "contact_points": [
              { "contact_point": "<REDACTED_PHONE>", "challenge_screen_content": { "heading": "...", "subheading": ["..."] } }
            ]
          },
          {
            "challenge": "SMS",
            "contact_points": [
              { "contact_point": "<REDACTED_PHONE>", "challenge_screen_content": { "heading": "...", "subheading": ["..."] } }
            ]
          }
        ],
        "see_more_options_response": null
      },
      "xfb_two_step_verification_recovery_content": null
    },
    "errors": []
  }
  ```

### 4. Step B3 · 发送 / 重发验证码：`useTwoStepVerificationSendCodeMutation`（`27297512486584094`）
- **请求 `variables`**（Stage 1 实测首次弹窗自动发 1 次 + 冷却 10s 后手动重发 1 次）：
  ```json
  {
    "encryptedContext": "<REDACTED_CTX:len=694>",
    "challenge": "EMAIL",
    "maskedContactPoint": "{masked_email}"
  }
  ```
- **响应骨架**：
  ```json
  {
    "data": {
      "xfb_two_step_verification_send_notification": {
        "is_success": true,
        "error_message": null
      }
    },
    "errors": []
  }
  ```

### 5. Step D · 提交 6 位验证码校验：`useTwoFactorLoginValidateCodeMutation`（`29046425138349150`）
- **请求 `variables`**：
  ```json
  {
    "code": {
      "sensitive_string_value": "<REDACTED_CODE>"
    },
    "method": "EMAIL",
    "flow": "SECURED_ACTION",
    "encryptedContext": "<REDACTED_CTX:len=694>",
    "maskedContactPoint": "{masked_email}",
    "next_uri": null,
    "shared_prefs_data": null,
    "trust_this_device": null,
    "logging_data": null
  }
  ```
  - 说明：原生抓包中 `shared_prefs_data` 为 `<OPAQUE_STR:len=3380>`；扩展端按 `null` 发送，并于 1.0 实机联调时验证兼容性。
- **响应骨架（HTTP `200`）**：
  ```json
  {
    "data": {
      "xfb_two_factor_login_validate_code": {
        "is_code_valid": true,
        "error_message": null,
        "next": null,
        "trusted_device_nonce": null,
        "user_id": null
      }
    },
    "errors": []
  }
  ```

### 6. Step E · 校验通过后原样重试授权
- `useTwoFactorLoginValidateCodeMutation` 返回 `is_code_valid: true` 后，原生立即**原样重发** `ProfilePlusCoreAppAdminInviteMutation`（`28337766255905652`），**未附带任何额外的 `two_step_verification` / `reauth` 字段**，由服务端会话标记放行并返回 `data.profile_plus_core_admin_invite.is_invite_sent === true` 及 `outgoing_core_app_admin_invites[]`。
- 校验通过后伴随发出 1 条非阻断辅助查询 `usePasskeyUpsellEligibilityCheckMutation`（`24998666569801021`）。

---

## 四、安全与清理核验

- 全程 100% 纯被动监听，零主动操作、零广告账户触碰、零 DOM 输入读取、零密码/验证码/TOTP 密钥/`encrypted_context` 原文/Cookie/Token 泄漏、零 `.har` 与原始响应落盘；
- 临时监听进程已停止，临时目录 `%TEMP%\ag-cap-w9b\` 与 `%TEMP%\ag-cap-w9b-1b\` 均已永久删除；
- 静态门禁 `node scripts/check.mjs --static-only` 退出码 `0`（5/5 项 `PASS`，`findings: 0`）。
