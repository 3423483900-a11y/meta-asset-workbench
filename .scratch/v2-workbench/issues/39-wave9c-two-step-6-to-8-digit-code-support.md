# 39 Wave 9C 支持 6–8 位安全验证码输入与校验（修复 8 位邮箱码被截断）

Status: done
Blocked by: 38

## 背景与上游依据

- 本票源自窗口 B 首次 1.0 实机闭环诊断报告 [wave9c-step7-4020001-diagnosis.md](../wave9c-step7-4020001-diagnosis.md)：
  - Step 0–6 全部实机通过，仅 Step 7 `useTwoFactorLoginValidateCodeMutation` 返回 `code: 4020001`；
  - 原生对照抓包与公开前端 JS 源码（`TwoFactorLoginMethodWithCode.react` / `useTwoFactorLoginValidateCode`）实证：Meta 原生 `EMAIL` 验证码长度实测为 **8 位（`codeLength: 8`，`is_code_valid: true`）**，而插件端将输入与正则硬限制为 **6 位**，导致 8 位邮箱验证码在输入/粘贴时被静默截断为前 6 位；同时 Meta 前端自身在信号未加载时亦允许 `shared_prefs_data: null`。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [ADR-0007](../../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md)。

---

## 实施范围

1. **`extension/transports/two-step-verification.mjs`**：
   - 将 `VALID_CODE_RE = /^\d{6}$/` 放宽为 `const VALID_CODE_RE = /^\d{6,8}$/;`（同步作用于 live `handleValidateTwoStepCode` 与 fixture `createTwoStepFixtureStore.handlers.validateTwoStepCode`）；
   - 将格式报错文案从 `请输入 6 位纯数字验证码` / `当前验证渠道不支持 6 位数字验证码校验` 更新为 `请输入 6–8 位纯数字验证码` / `当前验证渠道不支持数字验证码校验`；
   - 更新 `buildPresetScenario` 中 `EMAIL` 提示文案以兼容 6–8 位验证码（`TOTP` / `WHATSAPP` / `SMS` 保持准确描述）；
   - `handleValidateTwoStepCode` 保持 `shared_prefs_data: null`、`next_uri: null`、`trust_this_device: null`、`logging_data: null`（优先做最小可控变量验证）。
2. **`extension/ui/verification-drawer.mjs`**：
   - `#two-step-code-input`：`maxlength: '8'`、`placeholder: '请输入 6–8 位数字验证码'`；
   - `syncSubmitDisabled` 与 `handleSubmit`：改为 `const digits = String(codeInput.value ?? '').replace(/\D+/g, '').slice(0, 8);`，仅当 `digits.length >= 6 && digits.length <= 8` 时启用「确认验证」按钮并允许提交；
   - 更新界面标签与提示文案（`'6–8 位数字验证码'`、`'已发送验证码至 ...'`、`'支持 6–8 位验证码'`、`'请选择可用的验证码渠道'`、`'当前账号未下发可用的验证码渠道，请前往 Meta 原生页面完成验证'`；`TOTP` 仍保留 `'身份验证器（6 位动态码）'`）。
3. **`docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md`**：
   - 将 Wave 9B 修订章节中的 `6 位验证码` 精准更新为 `6–8 位验证码`（注明现网实测 `EMAIL` 验证码可为 8 位，`SMS` / `WHATSAPP` / `TOTP` 为 6 位）。
4. **测试覆盖与全量门禁**：
   - `tests/wave9b-two-step-transport.test.mjs`：新增断言覆盖 **8 位纯数字码（如 `12345678`）** 校验通过（live transport 与 fixture store 均覆盖），且 **5 位（`12345`）** 与 **9 位（`123456789`）** 均返回 `INVALID_INPUT` 且不消耗错误次数；
   - `tests/wave9b-two-step-ui-and-resume.test.mjs`：新增断言覆盖 8 位邮箱验证码输入不被截断、5 位禁提交、6 位与 8 位均可正常提交且提交前立刻清空 DOM、9 位以上截断至 8 位、零明文落盘；
   - 核对并按需同步 `qa/chrome-page.mjs` / `qa/chrome-bm-add-page.mjs` 中的文案断言；
   - 验收门禁：
     - `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`（退出码 `0`）
     - `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`（`BypassSandbox: true`，退出码 `0`，5 类静态 `findings: 0` + 全量单测 `fail 0 / skip 0 / cancelled 0` + `9/9` Chrome QA 全绿）。

---

## 安全红线与交付要求

- 严禁在任何 `.mjs` 文件（含注释）中硬编码 `doc_id` 数字常量；严禁将明文验证码、密码或 `encrypted_context` 写入持久化存储、日志或错误文案；严禁修改高敏队列 `5–12s` 间隔、`≤ 15` 上限与任何广告账户写逻辑；
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节下（禁止重复 `## Comments` 标题）；
- **对话结果以 Markdown 的形式产出**。

## Comments

### 交付摘要（2026-12-04）

1. **变更文件清单**：
   - 传输与夹具校验放宽：[extension/transports/two-step-verification.mjs](../../../extension/transports/two-step-verification.mjs)（`VALID_CODE_RE` 放宽为 `/^\d{6,8}$/`，同步作用于 live 与 fixture；格式报错文案更新为 `请输入 6–8 位纯数字验证码` / `当前验证渠道不支持数字验证码校验`；`buildPresetScenario` 邮箱提示同步为 `6–8 位数`；保持 `shared_prefs_data: null`、`next_uri: null`、`trust_this_device: null`、`logging_data: null`）。
   - 验证抽屉 UI 适配：[extension/ui/verification-drawer.mjs](../../../extension/ui/verification-drawer.mjs)（`#two-step-code-input` `maxlength: '8'`、`.slice(0, 8)`、允许 `6–8` 位数字提交并保持提交前立刻清空 DOM；同步界面提示文案为 `6–8 位` 且保留 `TOTP` 的 `身份验证器（6 位动态码）`）。
   - 架构决策同步：[docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md](../../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md)（更新 Wave 9B 修订章节为受控人工 `6–8 位验证码` 例外边界，注明现网 `EMAIL` 可为 8 位、`SMS`/`WHATSAPP`/`TOTP` 为 6 位）。
   - 单元测试与 Chrome QA：[tests/wave9b-two-step-transport.test.mjs](../../../tests/wave9b-two-step-transport.test.mjs)、[tests/wave9b-two-step-ui-and-resume.test.mjs](../../../tests/wave9b-two-step-ui-and-resume.test.mjs)、[qa/chrome-page.mjs](../../../qa/chrome-page.mjs)、[qa/chrome-bm-add-page.mjs](../../../qa/chrome-bm-add-page.mjs)（新增 live/fixture/UI 8 位数字码通过与 5/9 位拦截断言，同步 QA 文案）。

2. **门禁实测结果**：
   - `node scripts/check.mjs --unit-only`：退出码 `0`（5 类静态门禁 `findings: 0`，全量单元测试 `495/495` 通过、`fail 0 / skip 0 / cancelled 0`）。
   - `node scripts/check.mjs`（`BypassSandbox: true`）：退出码 `0`（5 类静态门禁 `findings: 0` + `495/495` 单元测试 + `9/9` Chrome 隔离 QA 全绿，均观测到 `HTTP(S) 请求 0，脚本错误 0`，总耗时 `105502 ms`）。
