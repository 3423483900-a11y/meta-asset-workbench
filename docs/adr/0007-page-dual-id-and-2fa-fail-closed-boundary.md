# 公共主页双轨编号五项互证与 2FA 遇闸即停边界

状态：V2 正式安全与领域边界决策（延续领域文档五项映射与 ADR-0005 保守阻断原则）。

## 背景

依据 [业务术语表](../../GLOSSARY.md)、[领域文档](../agents/domain.md#工程验收规则) 与 [ADR-0005](0005-browser-session-bizkit-dataset-semantics.md)，Meta 新版**公共主页**在平台侧存在两套互不相同的数字标识：对外链接与界面展示使用的**主页公开编号**，以及内部资产关系与授权写入接口消费的**主页内部编号**。若将外部编号直接透传给内部写接口或在字段缺失时静默回退，会导致跨主页误操作或隐蔽失败。此外，**BM** 主页**归属认领**/**访问权限申请**及个人**公共主页**批量授权均可能触发 Meta 账号级 2FA 闸门或错误码 `2136001`。

## 决策内容

1. **强制 3 跳解析与双轨编号五项互证**：**BM** 增加主页在写入前必须执行 3 跳只读解析（Hop 1 主页联想检索 → Hop 2 商业搜索候选映射 → Hop 3 GraphQL 主页详情确认），并与个人**公共主页**管理员读取及授权共同遵循**双轨编号五项互证**（**FB 账号**、所属范围、资产类型、**主页公开编号**、**主页内部编号**），锁死一对一映射。严禁将外部 Profile ID 充当内部 Page ID 透传给写接口，严禁缺失字段时静默回退；任一跳缺失、存在多义候选或五项不一致时，一律 fail-closed 返回 `READ_FAILED` 或 `INVALID_INPUT`。
2. **严格回执与写后回查**：个人**公共主页**批量授权仅在接口明确返回 `is_invite_sent === true` 时记为「已邀请，待接受」；**BM** 主页**访问权限申请**仅凭写后真实回查证据确认完成，严禁以空字段回执或外层成功状态伪造肯定结果。
3. **2FA 与 `2136001` 遇闸即停边界**：检测到 Meta 账号级 2FA 挑战、`SECURITY_CHALLENGE` 或错误码 `2136001` 时，立即触发**账号级安全熔断**，暂停同一 **FB 账号**下的全部待发提交并保留批次进度，在操作记录中以安全 DOM 锚点（严禁使用 `innerHTML`，仅白名单允许 `https://business.facebook.com/` 与 `https://www.facebook.com/` 链接）引导操作员前往 Meta 原生页完成验证后手动恢复。扩展**绝不**自动读取、代填、代理或绕过任何 2FA 或 CAPTCHA。

## 权衡与不可逆原因

- **只读多跳开销与误操作不可逆**：宁可承担 3 跳只读解析与双轨互证的额外请求开销，也不允许凭单号猜测或静默回退；**归属认领**与权限授予一旦误发至错误主体极难逆转。
- **合规与安全红线**：将 2FA 严格限定为遇闸即停并交由人工在原生页完成，是维持纯本地安全边界、避免账号风控升级与封禁的不可妥协底线。

## 2026-12 Wave 9B 修订：受控人工 6–8 位验证码校验例外边界

基于现网 `2136001`（`SECURED_ACTION`）实测归档（100% 标准 `RelayModern` GraphQL、零动态 Bloks，个人主页批量授权与 BM 增加主页共用同一套 4 项验证契约），在不削弱既有安全底线的前提下，确立以下受控人工 6–8 位验证码例外边界：

1. **遇闸即停基线不变**：检测到 `2136001` / `SECURITY_CHALLENGE` 时仍**立即触发账号级全局熔断**暂停同 **FB 账号**下的全部待发批次；仅允许白名单 4 项验证契约（`readTwoStepChallenge`、`listTwoStepMethods`、`sendTwoStepCode`、`validateTwoStepCode`）在持有有效纯内存 `challengeId` 时执行，且绝不绕过 `AUTH_EXPIRED`、`LOGIN_REQUIRED`、`RATE_LIMITED`、`IDENTITY_UNVERIFIED`。
2. **仅限人工手填 6–8 位数字验证码**：开放 `EMAIL` 主渠道、`WHATSAPP` / `SMS` 多方式切换及前向兼容 `TOTP`/`AUTHENTICATOR`/`AUTH_APP`（现网实测 `EMAIL` 验证码可为 8 位，`SMS` / `WHATSAPP` / `TOTP` 为 6 位）；严禁自动读取邮箱、短信、剪贴板或 TOTP 密钥；验证码明文与 `encrypted_context` 严禁写入 `localStorage`、`chrome.storage`、批次记录、审计流水、错误文案或诊断摘要。
3. **非码渠道一律 fail-closed 降级至 Meta 原生页**：`PASSKEY`（WebAuthn `rp.id: "accounts.meta.com"` 跨源不可代签）、App/设备审批、未知渠道、`TwoStepVerificationChallengePickerDialogQuery` 漂移失败（`PICKER_UNAVAILABLE`）、无可用验证码渠道、CAPTCHA 及 Checkpoint（如 `190/459`）一律保守阻断并引导前往 Meta 原生页面完成验证。
4. **错 3 次硬熔断**：单次挑战累计输错 3 次（`CHALLENGE_LOCKED`）立即销毁内存挑战、锁死状态并降级至 Meta 原生页。
5. **验过严格放行**：仅当 `useTwoFactorLoginValidateCodeMutation` 明确返回 `is_code_valid === true` 时才精准清除同账号的 `SECURITY_CHALLENGE` 停止键（绝不误清 `.wait` 限流或其他错误停止键），且仅在服务端已明确返回空业务载荷（未生效写入）时允许原样重试被拦项；余项继续维持 `5–12s` 随机间隔与 `≤ 15` 单批上限。
6. **契约外置纪律**：4 项 GraphQL `doc_id` 全部外置登记至 `extension/config/session-contracts.json`，所有 `.mjs` 源码（含注释）严禁出现硬编码 `doc_id`。
