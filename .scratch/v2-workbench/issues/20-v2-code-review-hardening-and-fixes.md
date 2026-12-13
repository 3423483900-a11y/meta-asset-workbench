# 20 V2 双轴审校硬缺陷修复与安全边界精修

Status: ready-for-agent
Blocked by: 19

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（用户故事 9–12、17–20、26、§2–§4）
- 规范与领域规则：[编码与架构规范](../../../CODING_STANDARDS.md) · [领域文档工程验收规则](../../../docs/agents/domain.md#工程验收规则)
- 前置结项：[19-wave4-chrome-qa-and-gate-green.md](19-wave4-chrome-qa-and-gate-green.md) · [任务清单](../ticket-breakdown.md)

## 实施范围

### 1. 禁止 `requestBmPageAccess` 伪造回查成功（`CODING_STANDARDS.md` §2.4）

- 修改 `extension/features/bm-workbench.mjs` 的 `ensureAddPageQueue.check`：
  - 移除 `(item.acknowledged === true && data.accessStatus === undefined)` 的宽松放行分支；
  - 仅当回查返回真实访问证据（`data.ownerBusiness?.id === execCtx.bmId || data.accessStatus === 'approved' || data.hasTargetBmAccess === true`）时才记完成，否则保守返回 `unknown`（「写后回查尚未确认主页访问权限状态，结果待核验」）。

### 2. 消除 `bm_connect` 邀请 `token` 落盘持久化（`CODING_STANDARDS.md` §5）

- 修改 `extension/features/bm-workbench.mjs`（`reviewBmConnect` / `confirmBmConnect` / `ensureConnectQueue`）：
  - 严禁将明文 `token` 写入 `plan.rows` 或任何 `localStorage` / `chrome.storage.local` 批次记录；
  - 改为仅存入纯内存浏览器会话存储 `chrome.storage.session`（例如 `bm.connect.session-tokens.v1.<accountId>`，键按 `itemKey` 索引）并配进程内 `Map` 兜底（供 Node 单测使用）；
  - 单项完成或批次结束/放弃时立即清除对应 `token`；工作台同一浏览器会话重开可从 `chrome.storage.session` 自动衔接，若会话存储缺失 `token` 则 fail-closed 返回 `AUTH_MISSING` / `INVALID_INPUT` 并提示重新导入；
  - 确保 `qa/chrome-bm.mjs` 重开恢复场景通过且持久化存储中零明文 `token`。

### 3. 账号级安全/登录熔断联动与原生页可点击引导（`CODING_STANDARDS.md` §4.4 + Spec US-12/19）

- 修改 `extension/session.mjs`：
  - 保持 `RATE_LIMITED`（`.wait`）原有的 `mode + accountId + bmId` 隔离不变（100% 兼容 V1 `tests/session-gate.test.mjs`）；
  - 对 `SECURITY_CHALLENGE`、`AUTH_EXPIRED`、`LOGIN_REQUIRED` 同步写入并监听账号级停发态（`mode + accountId`），使同一账号下不同 BM / `ACCOUNT` / `PERSONAL` 队列联动暂停，并在 `verify()` 核验成功后同步清理；
  - 删除重复的 `this._personalAdapterFactory = null;` 赋值行。
- 修改 `extension/ui/ops-drawer.mjs`：
  - 暂停原因中含白名单 Meta 原生设置 URL（仅允许 `https://business.facebook.com/...` 或 `https://www.facebook.com/...`）时安全构造 DOM 锚点链接（`target="_blank" rel="noopener noreferrer"`，严禁使用 `innerHTML`）；
  - 点击「继续」但平台暂停仍生效时给出显式状态提示，不再静默无反应。
- 修改 `extension/features/page-workbench.mjs`：
  - `2136001` 暂停文案补充对应主页原生设置页链接引导（如 `https://www.facebook.com/settings?tab=profile_access`）。

### 4. 主页双轨 ID 强互证、密码生命周期与解析边界收紧（`CODING_STANDARDS.md` §3.3、§4.3、§5）

- 修改 `extension/transports/page-session-transport.mjs` 与 `extension/features/page-workbench.mjs`：
  - `handleReadPageAdminPermissions` 与 `loadPageAdminRoster` 在 `profileBusinessId` 或 `delegatePageId` 缺失时 fail-closed 返回 `READ_FAILED`（不再 fail-open 跳过核对）；
  - 主页授权提交前接入 `assertFiveWayAssetIdentity` 校验，消除 `profileId || pageInternalId` 静默回退；
  - `ephemeralPasswords` 在批次结束、放弃或取消时立即清除，不再滞留整个会话；
  - 手动暂停批次时重置 `activeReauthedPageKey = null`，确保恢复时重新执行身份切换与密码重验；
  - `rememberedStore.load()` 返回 `CONFIG_UNAVAILABLE` 时显式向调用方报错停用，严禁静默视作无密码；
  - `parsePageAuthTargets` 补充支持 `https://www.facebook.com/<numeric-uid>` 纯数字路径形式。

### 5. BM 裸数字内部 Page ID 兼容、邀请角色升级回查、受邀人强校验与诊断去重

- 修改 `extension/transports/bm-session-transport.mjs`、`extension/features/bm-workbench.mjs` 与 `extension/features/bm-fixtures.mjs`：
  - `handleResolveBmPage`、`parseBmAddPageTargets` 与夹具支持输入裸数字内部 `pageInternalId`（Hop 2 按 `profileId === raw || objectId === raw` 唯一命中后再经 `assertFiveWayAssetIdentity` 双向锁死，且 Hop 3 遇到 vanity URL 时优雅回退核验或明确 fail-closed 提示）；
  - `ensureInviteQueue.check`：命中已有成员行时校验角色与预期一致（防止 `EMPLOYEE -> ADMIN` 升级未生效却误判完成）；
  - `handleReadBmInvitation`：要求明确存在 `invitedUserId` 才允许 `identityMatched: true`（缺少 `invitedUserId` 时 fail-closed 返回 `READ_FAILED`，不再仅凭 `viewerId` 放行）；
  - 消除 `bm-session-transport.mjs` 与 `page-session-transport.mjs` 中 `readMetaJsonResponse` 与外层 dispatcher 对同一失败重复记录两条诊断事件的问题。

### 6. 清理遗留脚手架与补测

- 移除 `extension/workbench.mjs` 中过期的 `PLACEHOLDER_META`（“Wave 2/3 接入中”）；
- 新增单元测试 `tests/v2-code-review-fixes.test.mjs`，逐项覆盖上述修复的回归断言；
- **兼容性红线**：严禁修改 `extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs`；严禁在 `extension/config/session-contracts.json` 写入任何未验活 `doc_id`。

## 验收标准与门禁命令

- 在仓库根目录执行完整门禁（Chrome QA 阶段须以 `BypassSandbox: true` 运行）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
- 必须全部通过退出码 `0`：
  1. 3 项静态门禁扫描全部 `PASS`（`findings: 0`）；
  2. 全量单元测试全部 `PASS`（`fail 0`、`skip 0`、`cancelled 0`）；
  3. 全部 9 组 Chrome 隔离 QA 脚本全部 `PASS`（`HTTP(S) 请求 0`、`脚本错误 0`）。
- 交付时将变更清单与全量门禁实测摘要追加至本票末尾的 Comments 章节。

## Comments

### 2026-12-02 实施变更清单与全量门禁实测摘要

#### 1. 变更文件清单
- **会话与公共传输基座**：
  - `extension/transports/session-base.mjs`：新增 `markFailureRecorded` 标记避免失败诊断重复落盘；`extractIdentityRecord` 校验 `isNumericId(value) || value === 'PERSONAL'`。
  - `extension/session.mjs`：保持 `RATE_LIMITED`（`.wait`）按 `mode + accountId + bmId` 单 BM 隔离不变；新增 `accountGlobalStops` 对 `SECURITY_CHALLENGE` / `AUTH_EXPIRED` / `LOGIN_REQUIRED` 在同一 `mode + accountId` 下全局联动暂停并在 `verify()` 成功后清除。
- **操作记录抽屉与工作台壳层**：
  - `extension/ui/ops-drawer.mjs`：使用纯 DOM `renderLinkedText` 仅将白名单 Meta 原生 URL（`https://business.facebook.com/...`、`https://www.facebook.com/...`）渲染为外链（零 `innerHTML`）；在平台暂停或来源限流仍生效时点击「继续」给出明确中文提示。
  - `extension/workbench.mjs`：移除过期 `PLACEHOLDER_META`（“Wave 2/3 接入中”），改由 `NAV_ITEMS` 推导导航与占位标签。
- **BM 管理（传输、模型与夹具）**：
  - `extension/transports/bm-session-transport.mjs`：`readMetaJsonResponse` 返回前标记 `markFailureRecorded` 消除重复诊断；`handleReadBmInvitation` 缺少 `invitedUserId` 时 fail-closed 返回 `READ_FAILED`；`handleResolveBmPage` 兼容裸数字 `pageInternalId`（经 `assertFiveWayAssetIdentity` 锁死）与 Hop 3 白名单 vanity URL。
  - `extension/features/bm-workbench.mjs`：移除 `ensureAddPageQueue.check` 的 `acknowledged && accessStatus === undefined` 伪造放行；`bm_connect` 邀请 token 改存 `chrome.storage.session` + 内存 `Map`（零落盘 `plan.rows` / `localStorage` / `chrome.storage.local`），终态立即清除；`ensureInviteQueue.check` 校验成员/邀请角色与预期 `item.role` 一致；支持裸数字 `pageInternalId` 解析与规范去重。
  - `extension/features/bm-fixtures.mjs`：`resolveBmPage` 支持裸数字 `pageInternalId` 查找（`SAMPLE_BM_PAGES` 保持完整不变）。
- **主页管理（传输、模型与 UI）**：
  - `extension/transports/page-session-transport.mjs`：`readMetaJsonResponse` 标记 `markFailureRecorded` 消除重复诊断；`handleReadPageAdminPermissions` 缺失双轨 ID 时 fail-closed 返回 `READ_FAILED`；移除写操作 `profileId || pageInternalId` 兜底并补充 `assertFiveWayAssetIdentity` 校验。
  - `extension/features/page-workbench.mjs`：`loadPageAdminRoster` 缺失双轨 ID 返回 `READ_FAILED`；`reviewPageBulkAuth` / `confirmPageBulkAuth` / `ensureAuthQueue` 接入 `assertFiveWayAssetIdentity`；`ephemeralPasswords` 在批次结束/放弃/取消后立即清除；手动暂停重置 `activeReauthedPageKey = null`；`resolveBatchPassword` 透传 `CONFIG_UNAVAILABLE`；`parsePageAuthTargets` 支持 `https://www.facebook.com/<numeric-uid>`。
  - `extension/features/page-management.mjs`：`openAuthDrawer` 遇到 `CONFIG_UNAVAILABLE` 时显式提示并禁用密码/复核控件。
- **回归测试**：
  - 新增 `tests/v2-code-review-fixes.test.mjs`，并同步更新 `tests/page-transport-and-crypto.test.mjs`、`tests/page-workbench.test.mjs`、`tests/session-queue.test.mjs`。
  - 未修改任何受限文件（`extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs`、`extension/config/session-contracts.json`）。

#### 2. 全量门禁实测摘要（`BypassSandbox: true`）
- **运行环境**：Node.js `v24.21.0`，Chrome `158.0.8127.107`（MV3 扩展 `1.0.0`）
- **门禁命令**：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
- **总结果**：`exit=0`，总耗时 `79200 ms`，失败项 `0`
  1. **静态门禁扫描**：`PASS`（`152 ms`）
     - `doc_id` 零硬编码扫描：`PASS`（`102 ms, findings: 0`）
     - 契约漂移扫描：`PASS`（`1 ms, findings: 0`）
     - 脱敏泄漏扫描：`PASS`（`49 ms, findings: 0`）
  2. **全量单元测试**：`PASS`（`1174 ms`，`419/419` 通过，`fail 0`、`cancelled 0`、`skipped 0`）
  3. **9 组 Chrome 隔离 QA**：全部 `PASS`，所有用例观测窗口 `HTTP(S) 请求 0`、`脚本错误 0`
     - `qa/chrome-smoke.mjs`：`PASS`（`1783 ms`）
     - `qa/chrome-queue.mjs`：`PASS`（`1526 ms`）
     - `qa/chrome-lookup.mjs`：`PASS`（`979 ms`）
     - `qa/chrome-share.mjs`：`PASS`（`5505 ms`）
     - `qa/chrome-accept.mjs`：`PASS`（`1271 ms`）
     - `qa/chrome-assign.mjs`：`PASS`（`15632 ms`）
     - `qa/chrome-bm.mjs`：`PASS`（`12970 ms`）
     - `qa/chrome-page.mjs`：`PASS`（`11660 ms`）
     - `qa/chrome-bm-add-page.mjs`：`PASS`（`26544 ms`）
