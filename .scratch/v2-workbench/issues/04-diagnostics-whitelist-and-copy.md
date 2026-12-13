# 04 扩展 session-diagnostics.mjs 纯数值/布尔诊断白名单与摘要导出底座

Status: ready-for-agent

## 背景与目标

当前 `extension/session-diagnostics.mjs` 仅导出了 `logLiveWarning(operation, { stage, status, code, subcode })`。V1 复盘与 V2 规格要求将其扩展为严格的纯数值/布尔/受控枚举白名单诊断底座，为新版仪表盘「复制脱敏诊断摘要」提供安全、结构化的数据来源，确保任何 Cookie、Token、密码、邮箱或真实业务数字 ID 绝无可能进入诊断输出。

## 具体交付物

1. **扩展 `extension/session-diagnostics.mjs`**：
   - **向后兼容**：完整保留 `logLiveWarning(operation, meta)` 原有行为，确保 V1 现有调用方与单元测试不受影响。
   - **严格白名单诊断记录与环形缓存**：
     - 维护固定上限（如最近 `50` 条）的内存环形事件缓存；
     - 导出 `recordDiagnostic(event)`、`getDiagnosticEvents()`、`clearDiagnostics()`；
     - 字段白名单仅允许：
       - 受控字符串常量/枚举：`operation`（合法操作名格式校验）、`stage`（受控阶段名）、`channel`（`'browser-session' | 'official-graph' | 'fixture'`）、`mode`（`'live' | 'fixture'`）、`errorCode`（大写字母/数字/下划线错误码）；
       - 纯安全整数：`status`、`code`、`subcode`、`durationMs`、`pageCount`、`itemCount`、`retryAt`、`timestamp`；
       - 纯布尔值：`ok`、`hasNextPage`、`identityVerified`、`throttled`；
     - **零泄露过滤**：任何不在白名单内的字段、嵌套对象、数组、非受控自由文本（如 `message`、`email`、`token`、`cookie`、`password`、`accountId`、`bmId`、`pixelId`、`pageId`）或包含长数字串/敏感前缀的值一律静默剥离，绝不报错中断主业务流程。
   - **脱敏摘要构建器**：
     - 导出 `buildSanitizedDiagnosticsSummary(snapshot)`：接收工作台传入的纯数值/布尔/枚举运行态计数（如 `mode`、`channel`、`identityVerified`、`loadedCounts`、`batchCounts`），合并近期白名单事件统计，输出固定 schema 的纯脱敏对象，并强制附加 `credentialsIncluded: false`。
2. **新增单元测试 `tests/session-diagnostics.test.mjs`**：
   - 测试 `logLiveWarning` 向后兼容；
   - 测试 `recordDiagnostic` 保留全部合法数值/布尔/受控枚举字段；
   - 测试向 `recordDiagnostic` 与 `buildSanitizedDiagnosticsSummary` 恶意注入 `cookie`、`accessToken`、`fb_dtsg`、`password`、`#PWD_BROWSER:5:...`、`email`、长数字 ID（如 `1000100010001`）及嵌套对象时，序列化输出中完全不可见且 `credentialsIncluded === false`；
   - 测试环形缓存超过上限（50 条）时正确淘汰最旧记录与 `clearDiagnostics()` 行为。

## 工程边界与约束

- `extension/session-diagnostics.mjs` 保持纯内存、零外部依赖、零持久化写入（不写 `localStorage` / `chrome.storage`）；
- 本票不改写 V1 工作台旧 UI；新 UI「仪表盘 → 复制脱敏诊断摘要」的界面绑定将在 Wave 1 接入本模块接口。

## 验收条件

1. 运行 `node --test tests/session-diagnostics.test.mjs`：全部用例通过（fail 0）。
2. 运行 `node --test "tests/*.test.mjs"`：全量既有单元测试与新增测试全部通过，退出码 0。
3. 在 `BypassSandbox: true` 下运行 `node qa/chrome-smoke.mjs`（或若 01 已完成则 `node scripts/check.mjs`）：退出码 0，确认未破坏既有 V1 扩展运行与控制台零报错。

## Comments

### 2026-12-01 实施与验收摘要

- **变更文件**：
  - [extension/session-diagnostics.mjs](../../../extension/session-diagnostics.mjs)：保持纯内存、零外部依赖与零持久化写入；完整保留 `logLiveWarning(operation, meta)` 原有 `console.warn` 行为并将脱敏事件同步记录至环形缓存；新增 `MAX_DIAGNOSTIC_EVENTS`（`50`）、`recordDiagnostic(event)`、`getDiagnosticEvents()`、`clearDiagnostics()` 与 `buildSanitizedDiagnosticsSummary(snapshot)`。
  - [tests/session-diagnostics.test.mjs](../../../tests/session-diagnostics.test.mjs)：按 TDD 红→绿流程新增 5 组单元测试，覆盖 `logLiveWarning` 向后兼容、全量白名单字段保留、非白名单字段及注入凭证/邮箱/长数字 ID/嵌套对象剥离、50 条环形缓存淘汰与不可变返回、`buildSanitizedDiagnosticsSummary()` 固定 Schema 与强制 `credentialsIncluded: false`。
- **边界核对**：未修改任何 V1 工作台 UI 文件，未引入第三方依赖。
- **验收命令与结果**（Node.js `v24.21.0`）：
  - `node --test tests/session-diagnostics.test.mjs`：5/5 通过，fail 0 / skip 0 / cancelled 0，退出码 `0`。
  - `node --test "tests/*.test.mjs"`：340/340 通过，fail 0 / skip 0 / cancelled 0，退出码 `0`。
  - `node qa/chrome-smoke.mjs`（`BypassSandbox: true`，`Chrome/157.0.8103.80`）：退出码 `0`，观测窗口内工作台与扩展后台外部 HTTP(S) 请求 `0`，脚本错误 `0`。
  - `node scripts/check.mjs --static-only`：`doc_id` 零硬编码扫描、契约漂移扫描、脱敏泄漏扫描均 `PASS`（findings: 0），退出码 `0`。
