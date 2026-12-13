# Wave 9C 实机诊断归档：Step 7 `useTwoFactorLoginValidateCodeMutation`（`code: 4020001`）对照分析

> 采集时间：2026-12-04（窗口 B `127.0.0.1:9223`）  
> 脱敏声明：全文已剔除所有真实数字 UID / Page ID / Profile ID / BM ID、真实用户名/姓名/邮箱/手机号、Cookie、Token、`fb_dtsg`、`lsd`、密码信封、验证码明文、`encryptedContext` 原文及 `shared_prefs_data` 原始叶子值（仅保留结构键名、类型与长度骨架）。

---

## 一、首次 Wave 9B 1.0 实机闭环观测结果

- **Step 0–6 全部通过**：窗口 B 重载扩展后，任意主页视角受权人解析（`9673725249401044`）、切主页（`29569331136046912`）、刷新 `fb_dtsg`、拉取公钥（`key_id: 27`）、密码重验（`24066063156313418`，`reauthIsSuccessful: true`）、触发 `2136001` 自动弹出 `#two-step-verification-dialog`、`TwoStepVerificationRootQuery`（`26677319665197312`）识别 `EMAIL`、`useTwoStepVerificationSendCodeMutation`（`27297512486584094`）自动发码（`is_success: true`）全部实机通过。
- **Step 7 阻断与安全降级**：扩展调用 `useTwoFactorLoginValidateCodeMutation`（`29046425138349150`）时，Meta 返回 HTTP `200` + `errors[0].code: 4020001`（`summary: "未知错误"`），扩展按 fail-closed 规则切换为原生页降级引导，全程 `Runtime.exceptionThrown = 0`、零明文泄漏。

---

## 二、原生 vs 插件 Step 7 逐项差异对照表

| 对比维度 | 原生实测（`is_code_valid: true`） | 插件实测（`code: 4020001`） | 差异判定 |
| --- | --- | --- | --- |
| `origin / pathname` | `https://www.facebook.com/api/graphql/` | `https://www.facebook.com/api/graphql/` | 一致 |
| `avType / userType` | `page_profile` / `page_profile`（`avEqualsUser: true`） | `page_profile` / `page_profile` | 一致 |
| `__comet_req / __a / __bid` | `"1"` / `"1"` / `"absent"` | `"15"` / `"1"` / `"absent"` | 次要（Step 5/6 用 `"15"` 亦成功） |
| `variables.code` | `{ sensitive_string_value: <len=8> }`（**8 位**） | `{ sensitive_string_value: <len=6> }`（**6 位硬截断**） | **关键差异（长度 8 vs 6）** |
| `variables.method / flow` | `"EMAIL"` / `"SECURED_ACTION"` | `"EMAIL"` / `"SECURED_ACTION"` | 一致 |
| `variables.encryptedContext / maskedContactPoint` | 非空（`695` 字节） / `{masked_email}` | 非空 / `{masked_email}` | 一致 |
| `variables.next_uri / trust_this_device / logging_data` | `null` / `null` / `null` | `null` / `null` / `null` | 一致 |
| `variables.shared_prefs_data` | `base64_json`（`rawLength: 3376`，解码 `2532` 字节，22 个 BD 信号键） | `null` | **次轮待验证项（Meta 前端自身亦允许 `null`）** |
| 服务端响应 | HTTP `200`，`is_code_valid: true`，`errors: []` | HTTP `200`，`errors: [{ code: 4020001 }]` | 原生放行，插件被拒 |

---

## 三、`shared_prefs_data` 脱敏骨架与公开 JS 构造逻辑

1. **22 项 BD 信号递归脱敏骨架（Base64 解码后 2,532 字节 JSON）**：
   - 包含键：`11020`、`30000`–`30008`、`30012`、`30013`、`30015`、`30018`、`30022`、`30040`、`30093`–`30095`、`30106`、`30107`、`30109`（均为 `{ ctx: { cn: "<str:len=34>" }, t: "<num>", v: ... }` 结构）。
2. **公开前端 JS 构造源码结论（提取自 `TwoFactorLoginMethodWithCode.react` / `useTwoFactorLoginValidateCode`）**：
   - **视角与加密**：`method === "EMAIL"` 时直接透传原始数字串，不走 `FXEncryptionUtils.encryptPasswordAsVariable`；`av` 与 `__user` 均为主页 Profile 视角。
   - **`shared_prefs_data` 允许 `null`**：Meta 前端函数 `C()` 定义为 `var e = BDCometLoginSignalCollectionTrigger.getSignalsAsJSONString(); return e != null && e !== "{}" ? Base64.encode(e) : null;`。

---

## 四、根因定界与最小两步修复策略

1. **已定位的确定性缺陷**：Meta 原生 `EMAIL` 验证码实测为 **8 位（`codeLength: 8`）**，而插件端 `verification-drawer.mjs`（`maxlength: '6'`、`digits.slice(0, 6)`、`digits.length !== 6`）与 `two-step-verification.mjs`（`VALID_CODE_RE = /^\d{6}$/`）硬性限制为 6 位，导致输入/粘贴 8 位邮箱验证码时被静默截断为前 6 位后发往服务端。
2. **修复路径（Ticket `#39` + 窗口 B 复测）**：
   - 先通过 **Ticket `#39`** 将输入与校验放宽至 **6–8 位纯数字（`/^\d{6,8}$/`、`maxlength: '8'`）**，保留 `shared_prefs_data: null` 并立刻在窗口 B 复测一次完整 1.0 闭环；
   - 若放宽至 8 位后直接返回 `is_code_valid: true` 即完成全闭环；若仍因 `shared_prefs_data: null` 报 `4020001`，再基于公开 JS 信号骨架评估合规补齐。
