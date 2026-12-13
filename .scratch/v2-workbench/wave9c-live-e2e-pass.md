# Wave 9C 1.0 真机全链路终验 PASS 归档

> **归档日期**：2026-12-04  
> **监控窗口**：窗口 B（`127.0.0.1:9223`，纯被动 CDP 脱敏监听）  
> **关联任务票**：[Ticket #39](issues/39-wave9c-two-step-6-to-8-digit-code-support.md) · 后续收口票 [Ticket #40](issues/40-wave9d-review-hardening-and-roster-ux.md)  
> **前置诊断**：[wave9c-step7-4020001-diagnosis.md](wave9c-step7-4020001-diagnosis.md)

---

## 一、总体结论

- **Wave 9C 1.0 插件内 8 位邮箱验证码全链路核心闭环：PASS**
  - **Step 7（`codeLength: 8` + `shared_prefs_data: null` 直接放行）**：`useTwoFactorLoginValidateCodeMutation`（`29046425138349150`，seq: 36）以 `codeLength: 8`、`sharedPrefsDataType: "null"`、`avType: "page_profile"` 发送后，Meta 返回 HTTP 200、`is_code_valid: true`、`errors: []`，彻底消除了上一轮的 `code: 4020001`。
  - **Step 8（自动原样重试完成授权）**：`ProfilePlusCoreAppAdminInviteMutation`（`28337766255905652`，seq: 42）返回 HTTP 200、`is_invite_sent: true`、`outgoingInviteCount: 1`、`errors: []`（批次进度卡显示 `执行结束`、`已邀请，待接受（全部管理权限）`）。注：Step 7 通过后至 Step 8 发邀前观测到 1 次冗余切号与 1 轮冗余重验（非阻断性能现象，已纳入 Ticket `#40` 根治）。
  - **Step 9（自动切回个人主号）**：批次进入 `finished` 后自动发出 `CometProfileSwitchMutation`（`29569331136046912`，seq: 43），HTTP 200、`targetType: "personal"`、`restoredToPersonal: true`、`errors: []`。
  - **Step 10（管理员列表回查与撤销）**：在原测试主页（P1）上观测到原生端完成一次测试邀请撤销（`ProfilePlusCancelAdminInviteMutation` `29139951252361418`，seq: 10，`inviteRemovedFromOutgoing: true`）；而在新测试主页（P2）授权完成后，因 Step 9 已自动切回个人主号，插件内「管理员列表」直接请求 `GET /settings/?tab=profile_access` 时未切入该主页视角，状态栏提示 `读取公共主页管理员权限失败 · 未能解析服务端预载数据`（未误触其他项，判定 `PARTIAL`，已纳入 Ticket `#40` 根治）。

---

## 二、Step 0–10 端到端被动监控判定表

| 步骤 | `friendlyName` / 端点 | `doc_id` | HTTP 状态 | 脱敏关键字段 | 判定 |
| --- | --- | --- | --- | --- | --- |
| Step 0 | 扩展重载与 Ticket `#39` 运行态核验 | — | — | `reloadExecuted: true`、`workbenchReopened: true`、`hasMaxLength8: true`、`has6To8Regex: true`、`hasRequeueChallengeAndResume: true`、`hasDialogInDom: true` | **PASS** |
| Step 1 | `useProfilePlusAddPermissionsSearchDataSourceQuery`（seq: 24/26） | `9673725249401044` | `200` | `avType: "personal"`、`searchResultCount: 1`、`errors: []` | **PASS** |
| Step 2 | `CometProfileSwitchMutation` + `/ajax/bootloader-endpoint/`（seq: 27–28） | `29569331136046912` | `200 / 200` | `avType: "personal"`、`targetType: "page_profile"`、`hasSwitchedId: true`、`switchedIdMatchesTarget: true`、`hasDtsgInitialData: true`、`hasLsd: true`、`errors: []` | **PASS** |
| Step 3 | `GET www.facebook.com/login/` + `ProfilePlusReauthPasswordStepQuery` + `ProfilePlusMarkReauthedMutation`（seq: 29–31） | `23900760922861576` / `24066063156313418` | `200 / 200 / 200` | `key_id: 27`、`avType: "page_profile"`、`hasPasswordEnvelope: true`、`reauthIsSuccessful: true`、`errors: []` | **PASS** |
| Step 4 | `ProfilePlusCoreAppAdminInviteMutation`（seq: 32） | `28337766255905652` | `200` | `avType: "page_profile"`、`errors[0].code: 2136001`、`dataFieldIsNull: true`、`hasEncryptedContext: true`（695 字节）、`sensitive_action: "page_admin_create_invite"`、`dialogAutoOpened: true` | **PASS** |
| Step 5 | `TwoStepVerificationRootQuery`（seq: 34） | `26677319665197312` | `200` | `avType: "page_profile"`、`reqHasEncryptedContext: true`、`defaultMethod: "EMAIL"`、`hasMaskedContactPoint: true`（`{masked_email}`）、`can_try_another_way: false`、`cooldown_seconds: 10`、`errors: []` | **PASS** |
| Step 6 | `useTwoStepVerificationSendCodeMutation`（seq: 35） | `27297512486584094` | `200` | `avType: "page_profile"`、`challenge: "EMAIL"`、`hasMaskedContactPoint: true`、`is_success: true`、`hasErrorMessage: false`、`errors: []` | **PASS** |
| Step 7 | `useTwoFactorLoginValidateCodeMutation`（seq: 36） | `29046425138349150` | `200` | `hasSensitiveStringValue: true`、`codeLength: 8`、`method: "EMAIL"`、`flow: "SECURED_ACTION"`、`sharedPrefsDataType: "null"`、`is_code_valid: true`、`errors: []` | **PASS** |
| Step 8 | `ProfilePlusCoreAppAdminInviteMutation`（seq: 42） | `28337766255905652` | `200` | `avType: "page_profile"`、`is_invite_sent: true`、`outgoingInviteCount: 1`、`errors: []`（`redundantSwitchCount: 1`、`redundantReauthCount: 2`） | **PASS（含优化线索）** |
| Step 9 | `CometProfileSwitchMutation`（seq: 43） | `29569331136046912` | `200` | `avType: "page_profile"`、`targetType: "personal"`、`restoredToPersonal: true`、`errors: []` | **PASS** |
| Step 10 | `ProfilePlusCancelAdminInviteMutation` / 插件「管理员列表」 | `29139951252361418` | `200` | 原主页 P1 原生撤销观测 `inviteRemovedFromOutgoing: true`（seq: 10）；新主页 P2 在 Step 9 切回个人主号后，插件「管理员列表」读取报错 `未能解析服务端预载数据`（seq: 58） | **PARTIAL** |

---

## 三、两项非阻断优化发现与源码定界（均已纳入 Ticket #40）

1. **Step 8 存在 1 次冗余切号与 1 轮冗余重验**：
   - **现象**：`seq: 36`（Step 7 `is_code_valid: true`）后到 `seq: 42`（Step 8 `is_invite_sent: true`）之间依次出现了 `CometProfileSwitchMutation`（seq: 37）以及 `ProfilePlusReauthPasswordStepQuery` + `GET /login/` + `ProfilePlusMarkReauthedMutation`（seq: 39–41）。
   - **源码定界**：`extension/features/page-workbench.mjs` 中全局标量 `pendingVerifiedPageKey` 被 `queue.subscribe` 遍历历史 `finished`/`abandoned`/`paused` 批次时无条件清空（且 `hydrateOpsQueues()` 与 `mount()` 双实例未共享同一运行态状态包），导致 `onVerified` 时 `pendingVerifiedPageKey === pageKey` 失效，未能跳过二次切号与重验。
2. **Step 10 插件「管理员列表」在个人主号态下读取 SSR 预载数据失败**：
   - **现象**：Step 9 已自动将当前会话切回个人主号（`i_user` 清除），此时在插件「管理员列表」点击查看新测试主页 P2 时，`readPageAdminPermissions`（`GET www.facebook.com/settings/?tab=profile_access`）虽返回 HTTP 200，但页面按个人主号渲染，不包含主页管理名册 SSR 节点。
   - **源码定界**：Meta 对 `GET /settings/?tab=profile_access` 忽略 `&profile_id=` 参数、仅按 `i_user` Cookie 渲染主页 SSR 预载，而 `loadPageAdminRoster`（`extension/features/page-workbench.mjs`）在个人主号态下未像 `cancelPendingPageInvite` 那样自动切入主页视角。
   - **清理提醒**：窗口 B 新测试主页 P2 上仍保留 1 条发往 `{target_profile}` 的待处理测试邀请；待 [Ticket #40](issues/40-wave9d-review-hardening-and-roster-ux.md) 落地后，可直接用插件内「管理员列表」实机复测并顺手撤销该测试邀请。

---

## 四、安全自检与清理确认

- **零泄漏与红线核验**：全程未修改仓库任何文件、未触碰任何广告账户、未读取密码框或验证码框明文、未落盘 `.har` 或原始响应体；已剔除所有真实数字 ID、主页名称、个人姓名、用户名（`{target_profile}`）及邮箱（`{masked_email}`）。
- **运行态异常统计**：监听全程 `Runtime.exceptionThrown` 数量为 `0`。
- **存储安全自检（布尔级）**：
  - `localStorage`（10 个键）：`localStorageHasSensitiveLeak: false`、`localStorageHasRememberedPwdKey: false`。
  - `chrome.storage.local`（9 个键）：`chromeStorageHasSensitiveLeak: false`、`chromeStorageHasRememberedPwdKey: true`（受控「记住密码」独立键，零 `encrypted_context` / `#PWD_BROWSER` / `sensitive_string_value` / 验证码残留）。
- **监听进程与临时目录清理**：CDP 监听进程已优雅停止（`W9C_LISTENER_STOPPED_CLEANLY`），临时目录 `%TEMP%\ag-cap-w9c-e2e\` 已永久删除（`temp_exists=False`）。
- **仓库静态门禁**：`node scripts/check.mjs --static-only` 5/5 项扫描全部 `PASS`（`findings: 0`，退出码 `0`）。
