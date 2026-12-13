# 05 公共会话基座抽离、禁裸 throw 与 V1-RETRO 回归加固

Status: ready-for-agent
Blocked by: 01, 02, 03, 04

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（§3 模块拆分与架构边界、§4.6 V1 复盘高优缺陷同步收口）
- 规范依据：[CODING_STANDARDS.md](../../../CODING_STANDARDS.md)（§1 冻结 [meta-session-transport.mjs](../../../extension/meta-session-transport.mjs) 新增业务、§2 禁 handler 裸 `throw` 与写白名单诊断、§3 双通道隔离、§4 严格分页与五项 ID 互证）
- 复盘依据：[V1 阶段复盘与 V2 接入清单](../../../docs/V1-RETRO.md)（4 项高优评审发现）
- 关联模块：[session-diagnostics.mjs](../../../extension/session-diagnostics.mjs) · [environment.mjs](../../../extension/environment.mjs) · [meta-session-transport.mjs](../../../extension/meta-session-transport.mjs)

## 实施范围

### 1. 新建公共会话传输基座 `extension/transports/session-base.mjs`

为后续 Wave 2–4 的 BM 域、主页域提供共享底座（保持 V1 行为不被破坏）：

1. **严格分页归一化 `normalizePageInfo(...)`**：
   - 仅当 `page_info.has_next_page === true` 且 `end_cursor` 非空、未重复时允许续页；`has_next_page === false` 即结束查询，即使 `end_cursor` 非空。
   - 缺标志、异常原生续页信息、游标重复或格式矛盾时，返回 `has_next_page: undefined`，严禁折算为末页。
2. **JSON 与登录/检查点页识别**：
   - 导出 `parseJsonBody(...)`（兼容 `for (;;);` 防劫持前缀）与 `detectAuthPageIssue(...)`。
3. **统一错误归一化与白名单诊断上报**：
   - 导出 `normalizeTransportFailure(...)` / `classifyMetaError(...)`，明确将 `code === 2136001`（含 `challenge_type === 'reauth'`）统一映射为 `SECURITY_CHALLENGE`（全局暂停同身份队列，严禁自动代填或绕过 2FA）。
   - 返回 `Failure` 或关键告警前，调用 `extension/session-diagnostics.mjs` 的 `recordDiagnostic(...)`，仅允许写入受控枚举（`operation`、`stage`、`channel`、`mode`、`errorCode`）、纯整数与纯布尔值，严禁附带自由文本、凭证或 8 位以上数字 ID。
4. **五项 ID 互证辅助函数 `assertFiveWayAssetIdentity(...)`**：
   - 在同一身份下核验「账号 + BM + 资产类型 + 业务编号 + 内部对象编号」五项强互证（同时覆盖像素 `P1 ↔ OBJ1` 与主页 `profile_id ↔ page_internal_id`），出现一对多歧义或任一项不符时立即 fail-closed 阻断。

### 2. 对 `extension/meta-session-transport.mjs` 执行仅限加固的最小手术

严格遵守冻结规则：**严禁向该文件新增任何 V2 BM 或主页业务操作**，仅修复静态隐患并接入白名单诊断：

1. **消除内部 handler 裸 `throw` 与顶层裸 `throw error;`**：
   - 清理 `meta-session-transport.mjs` 内部 handler 的裸 `throw`（重点检查 lines 505、634、713、714、764、2104、2108 等异常结构分支）以及顶层 `catch` 的 `throw error;`（line 2288）；
   - 一律归一化为标准 `Failure`（读操作返回 `READ_FAILED`，写操作返回 `RESULT_UNKNOWN` 或对应已知结构化错误码），并写入 `recordDiagnostic({ operation, stage, channel: 'browser-session', mode: 'live', errorCode, status, code, subcode, ok: false, throttled, retryAt })`。
2. **接入 `2136001` 统一拦截**：
   - 在响应错误分类中将 `code === 2136001` 稳定映射至 `SECURITY_CHALLENGE`。
3. **关键路径诊断落盘（纯内存白名单）**：
   - 在 `verifyIdentity` 及业务读写成功/失败关键节点写入脱敏白名单事件，供仪表盘「复制脱敏诊断摘要」汇总。

### 3. 补齐 `extension/environment.mjs` 存储异常白名单诊断

- 在 `environment.mjs`（lines 115–118 `storageArea.get(CONNECTION_KEY)` 异常分支）补充写入：
  `recordDiagnostic({ operation: 'verifyIdentity', stage: 'storage-read', channel: 'official-graph', mode: 'live', errorCode: 'CONFIG_UNAVAILABLE', ok: false })`；
- 保持 fail-closed 行为：返回 `CONFIG_UNAVAILABLE`，绝不当作「无配置」静默切往 Browser Session。

### 4. 新增回归单元测试 `tests/session-base-and-retro.test.mjs`

- 覆盖 `createMetaSessionTransport` 面对畸形数组、缺状态字段、异常分页或意外异常时**绝不抛出未捕获异常**，一律返回标准 `Failure` 并写入白名单诊断；
- 覆盖 `code === 2136001` 统一映射为 `SECURITY_CHALLENGE` 并触发同身份停发；
- 显式回归 `V1-RETRO` 4 项高优反例：
  1. 伙伴未命中 / 仅能看见 / 关系字段缺失 / 查询范围不完整均 fail-closed 保留未知，不触发重复写入；
  2. 协议接受缺少针对同一协议的业务确认时保留 `RESULT_UNKNOWN`（「结果待核验」），绝不凭外层成功伪造「已接受」；
  3. `chrome.storage.local.get` 抛错返回 `CONFIG_UNAVAILABLE` 且零网络请求、不切换通道；
  4. 末页仍带游标、续页缺游标、游标循环、异常原生续页信息均不折算末页，缺业务编号不回退到普通数字 `id`；
- 覆盖注入合成敏感金丝雀（Cookie、Token、邮箱、真实长 ID）后调用 `buildSanitizedDiagnosticsSummary()`，断言 `credentialsIncluded === false` 且摘要中零敏感残留。

## 验收标准与门禁命令

- 执行 `node scripts/check.mjs --unit-only` 退出码为 `0`（3 项静态扫描全部 `PASS` 且 `findings: 0`，原有 340 项与新增单测全部通过，`fail` / `skip` / `cancelled` 均为 0）。
- `extension/meta-session-transport.mjs` 未新增任何 V2 业务操作，所有 `doc_id` 保持外置、源码零硬编码。

## Comments

### 2026-12-01 实施与验收摘要

- **变更文件**：
  - [extension/transports/session-base.mjs](../../../extension/transports/session-base.mjs)：新建公共会话传输基座，导出 `normalizePageInfo`（严格分页归一化，仅 `has_next_page === true` 且游标非空未重复续页，异常/矛盾/缺标志返回 `undefined`）、`parseJsonBody`（兼容 `for (;;);` 前缀）、`detectAuthPageIssue`、`classifyMetaError`（统一将 `code === 2136001` 与 `challenge_type === 'reauth'` 映射为 `SECURITY_CHALLENGE`）、`normalizeTransportFailure`（统一归一化为标准 `Failure` 并写白名单诊断）与 `assertFiveWayAssetIdentity`（覆盖像素与主页的账号 + BM + 资产类型 + 业务编号 + 内部对象编号五项强互证与一对多/多对一歧义阻断）。
  - [extension/meta-session-transport.mjs](../../../extension/meta-session-transport.mjs)：严格遵守冻结规则，未新增任何 V2 业务操作；抽离公共基座复用、消除内部 handler（`buildPath`、`fetchVisibleBusinesses`、`listPixels`、`listAdAccounts`、`readAssignmentAccount`、`assignPixel`）与顶层 `catch` 的裸 `throw`、接入 `2136001` 统一拦截，并在身份核验及业务读写关键路径接入白名单诊断。
  - [extension/session-diagnostics.mjs](../../../extension/session-diagnostics.mjs)：扩展 `logLiveWarning` 透传可选白名单字段（`channel`、`mode`、`errorCode`、`throttled`、`retryAt`、`identityVerified`）至 `recordDiagnostic`，保持 `console.warn` 输出形状向后兼容。
  - [extension/environment.mjs](../../../extension/environment.mjs)：在 `storageArea.get(CONNECTION_KEY)` 异常分支保持 `CONFIG_UNAVAILABLE` fail-closed 阻断，并补齐 `recordDiagnostic({ operation: 'verifyIdentity', stage: 'storage-read', channel: 'official-graph', mode: 'live', errorCode: 'CONFIG_UNAVAILABLE', ok: false })`。
  - [tests/session-base-and-retro.test.mjs](../../../tests/session-base-and-retro.test.mjs)：新增 5 组回归测试，覆盖基座分页/解析/错误映射/五项 ID 互证、畸形数据与异常下零未捕获异常、`2136001` 安全验证停发、`V1-RETRO` 4 项高优反例及脱敏金丝雀零泄露。
- **合规核对**：`extension/meta-session-transport.mjs` 未新增任何 V2 业务操作；所有 `doc_id` 保持外置，源码零硬编码。
- **验收命令与结果**（Node.js `v24.21.0`）：
  - `node scripts/check.mjs --unit-only`：退出码 `0`。
  - 静态门禁扫描：3 项全部 `PASS`（`doc_id 零硬编码扫描`、`契约漂移扫描`、`脱敏泄漏扫描`，`findings: 0`）。
  - 全量单元测试：349/349 通过（`pass 349`、`fail 0`、`cancelled 0`、`skipped 0`）。
