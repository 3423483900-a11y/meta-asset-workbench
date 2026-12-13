# 34 Wave 8.6 BM 当前登录账号权威自身识别加固（`readSelfBusinessUsers`）

Status: ready-for-agent
Blocked by: 33

## 背景与上游依据

- 本票源自 Wave 8.6 实机只读探针报告：[Wave 8.6 Probe H 诊断报告](../wave86-probe-h-diagnosis.md)。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [ADR-0002](../../../docs/adr/0002-operation-identifiers.md) · [ADR-0004](../../../docs/adr/0004-browser-session-transport.md)。
- **实机根因定论**：
  1. `BizKitSettingsPeopleTableListPaginationQuery`（`28178642815148308`）返回的人员 `id` 为 BM 域 `BusinessUser.id`（非个人 `c_user`），响应中不存在唯一区分当前操作员自身行的内置标记字段，且操作员在 BM 内的姓名可能与个人账号 `me.name` 不一致。
  2. `GET /v18.0/me/business_users?fields=id,business{id},email,name&limit=100`（`EAAI` / `EAAB` 均 HTTP `200`）直接返回当前操作员在所有关联 BM 下的精确 `BusinessUser.id`、邮箱与姓名，与 `28178642815148308` 本人行 `100%` 精确匹配。

---

## 实施范围

### 1. 双向登记只读契约 `readSelfBusinessUsers`

- `extension/config/session-contracts.json`（`reads` 下）：
  ```json
  "readSelfBusinessUsers": {
    "channel": "browser-session",
    "operation": "readSelfBusinessUsers",
    "apiVersion": "v18.0",
    "method": "GET",
    "strategy": "graph",
    "token": "EAAI",
    "fallbackTokens": ["EAAB"],
    "path": ["me", "business_users"]
  }
  ```
- `extension/contract-adapter.mjs`：
  - 将 `'readSelfBusinessUsers'` 加入 `sessionOperations` 与 `BM_SESSION_OPERATIONS`；
  - 在 `supportedSession` 校验 `operation === 'readSelfBusinessUsers'` 须满足 `contract.strategy === 'graph' && contract.path.join('/') === 'me/business_users'`。
- `extension/features/bm-management.contracts.json`：在 `fixture.reads` 下新增 `"readSelfBusinessUsers": {}`。
- `extension/features/bm-fixtures.mjs`：新增 `readSelfBusinessUsers(input, context)` 返回测试 BM 对应的 `{ byBmId, count, complete: true }`。

### 2. 实现 `handleReadSelfBusinessUsers` 与纯内存短时缓存（`extension/transports/bm-session-transport.mjs`）

- 将 `'readSelfBusinessUsers'` 加入 `ACCOUNT_SCOPED_BM_OPS`（同时兼容 `ACCOUNT` 作用域与单 BM 作用域）、`GET` 方法清单及 `switch (operation)` 路由。
- 新增纯内存短时缓存 `selfBusinessUsersCache` 与并发去重 `selfBusinessUsersInflight`：
  - 缓存键绑定 `${bound.accountId}:${bound.revision}`，TTL `5 * 60 * 1000` ms，**严禁落盘 `localStorage`**；
  - 在 `onAuthFailure` 触发时立即清空缓存与 in-flight 表；
  - 每次读取（含命中缓存）前均须先执行 `verifyScopeAndGate`。
- 分页调用 `callAdsGraph`（`path: ['me', 'business_users']`，`params: { fields: 'id,business{id},email,name', limit: '100', ...(after ? { after } : {}) }`），使用 `normalizePageInfo(res.data, { seenCursors })` 严格校验分页完整性（游标异常 fail-closed）。
- 白名单投影构造 `byBmId[bmId] = { businessUserId, bmId, email, name }`，返回 `{ ok: true, data: { byBmId, count: Object.keys(byBmId).length, complete: true } }`。

### 3. 在 `extension/features/bm-workbench.mjs` 接入权威 `BusinessUser.id` 自身保护

- 升级 `isCurrentAccountMember(row, context)`（L564–L596）：
  1. 若 `numericId(context?.selfBusinessUserId)`，比对 `[row.businessUserID, row.businessUserId, row.id]` 命中即返回 `true`；
  2. 保留原有个人 `accountId`、`row.isSelf === true` 判定；
  3. 姓名比对扩充 `context?.selfBusinessUserName`；邮箱比对扩充 `context?.selfBusinessUserEmail`。
- 在 `createBmWorkbench` 内维护会话级纯内存 `selfBusinessUserByBmId`（`sessionSignal` 中止时清空）与 `resolveSelfContext(scope, bmId, signal)`：
  - `loadBmPeopleAndInvites(bmId, { signal })` 与 `listBmPeopleAndInvites` 通过 `Promise.all` 并行获取自身映射（仅在 `scope.adapter.availability?.('readSelfBusinessUsers')?.ok` 时发起；若返回 `GLOBAL_STOP_CODES` 立即熔断透传，其他非致命失败优雅降级不阻断人员列表）；
  - `reviewBmRemoveMembers({ bmId, items, signal })` 同样先经 `resolveSelfContext` 注入 `selfBusinessUserId` / `selfBusinessUserEmail` / `selfBusinessUserName` 后再调用 `classifyBmRemovablePerson`，确保绕过 UI 直接提交亦触发 `SELF_REMOVAL_BLOCKED`。

### 4. 文档与回归测试

- 更新 `docs/HANDOFF-V2-ARCHITECTURE.md`（同步最新已验活契约计数：**22 项读 + 14 项写**，BM **13/13**）。
- 新增 `tests/wave86-self-business-user.test.mjs`，覆盖：
  1. `readSelfBusinessUsers` 双向契约校验与非法配置 fail-closed；
  2. `handleReadSelfBusinessUsers` 分页、`${accountId}:${revision}` 纯内存缓存命中、`onAuthFailure` 失效及全局停发；
  3. `loadBmPeopleAndInvites` → `classifyBmRemovablePerson` → `reviewBmRemoveMembers` → `openRemoveAuthDrawer` 在「`BusinessUser.id !== c_user`、BM 姓名 `!== accountName` 且无 `context.accountEmail`」场景下准确识别 `当前账号`（含与 `审批移除中` 叠加时同时展示 `["当前账号", "审批移除中"]` 且无重复红标）；
  4. 未配置 `readSelfBusinessUsers` 的自定义 stub 保持优雅降级、无回归。

---

## 兼容性与安全红线

- **仅允许修改**：`extension/config/session-contracts.json`、`extension/contract-adapter.mjs`、`extension/features/bm-management.contracts.json`、`extension/features/bm-fixtures.mjs`、`extension/transports/bm-session-transport.mjs`、`extension/features/bm-workbench.mjs`、`docs/HANDOFF-V2-ARCHITECTURE.md`、`tests/*.test.mjs` 与本票 `## Comments`。
- **严禁修改**：`extension/meta-session-transport.mjs`、`extension/session-provider.mjs`、`extension/session.mjs`、`extension/features/bm-management.mjs`、`extension/features/page-*`、`extension/transports/page-*`、`extension/shell.css`、`extension/ui/*` 及任何广告账户写逻辑。
- **验收门禁**：
  1. 轻量单测：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
  2. 全量门禁（需 `BypassSandbox: true`）：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
  - 退出码必须为 `0`（5 类静态门禁 `findings: 0`，全量单元测试 `fail 0` / `skip 0` / `cancelled 0`，9/9 Chrome 隔离 QA 全绿）。
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节下（禁止重复 `## Comments` 标题），并以 **Markdown** 输出交付报告。

## Comments

### 交付记录（Wave 8.6 BM 当前登录账号权威自身识别加固 `readSelfBusinessUsers`）

- **变更文件清单**：
  - `extension/config/session-contracts.json`：在 `reads` 下登记 `readSelfBusinessUsers`（`v18.0`、`GET`、`graph`、`EAAI`/`EAAB`、`me/business_users`）。
  - `extension/contract-adapter.mjs`：将 `readSelfBusinessUsers` 加入 `sessionOperations` 与 `BM_SESSION_OPERATIONS`，并在 `supportedSession` 校验 `strategy === 'graph' && path.join('/') === 'me/business_users'`。
  - `extension/features/bm-management.contracts.json` 与 `extension/features/bm-fixtures.mjs`：在 `fixture.reads` 注册并实现 `readSelfBusinessUsers` 测试夹具。
  - `extension/transports/bm-session-transport.mjs`：将 `readSelfBusinessUsers` 加入 `ACCOUNT_SCOPED_BM_OPS`、`GET` 清单与路由；实现 `handleReadSelfBusinessUsers`，支持分页游标完整性校验、`${accountId}:${revision}` 纯内存 5 分钟短时缓存（零 `localStorage` 落盘）与 `in-flight` 并发去重、`verifyScopeAndGate` 每次强制前置校验及 `onAuthFailure` 立即清空。
  - `extension/features/bm-workbench.mjs`：升级 `isCurrentAccountMember` 优先比对 `selfBusinessUserId` 并扩充 `selfBusinessUserName` / `selfBusinessUserEmail`；在 `createBmWorkbench` 新增会话级纯内存 `selfBusinessUserByBmId` 与 `resolveSelfContext`，并在 `loadBmPeopleAndInvites`（并行 `Promise.all`）、`reviewBmRemoveMembers` 与 `confirmBmRemoveMembers` 中统一注入自身映射，未配置契约/非致命失败优雅降级，遇 `GLOBAL_STOP_CODES` 立即熔断透传。
  - `docs/HANDOFF-V2-ARCHITECTURE.md`：更新 §1.4 契约计数为 `22 项读 + 14 项写`（BM `13/13`）及单元测试索引。
  - `tests/page-live-unlock-contracts.test.mjs` 与 `tests/wave86-self-business-user.test.mjs`：同步读契约总数断言，并新增 4 组测试覆盖契约校验、缓存/分页/鉴权失效、`BusinessUser.id !== c_user` 且姓名不同/无邮箱下的 `当前账号`（含叠加 `审批移除中`）识别禁用与 `SELF_REMOVAL_BLOCKED` 拦截、以及未配置/非致命失败优雅降级。
- **门禁实测摘要**：
  - 轻量门禁 `node scripts/check.mjs --unit-only`：退出码 `0`，5 类静态门禁 `findings: 0`，全量单元测试 `476/476` 通过（`fail 0` / `skip 0` / `cancelled 0`）。
  - 全量门禁 `node scripts/check.mjs`（`BypassSandbox: true`）：退出码 `0`（总耗时 `87708 ms`，失败项 `0`），5 类静态门禁 `findings: 0`，全量单元测试通过，`9/9` Chrome 隔离 QA 全部 `PASS` 且输出 `HTTP(S) 请求 0，脚本错误 0`。
