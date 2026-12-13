# 13 主页传输基座、WebCrypto 本地加密与个人作用域

Status: ready-for-agent
Blocked by: 05, 06, 07, 08, 09

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（User Stories 16–20、`4.5 主页管理与个人授权`、`4.7 分级防风控串行节奏与单批上限`）
- 现网实测与规范：[公共主页访问权限契约](../../page-management/contracts.md) · [CODING_STANDARDS.md](../../../CODING_STANDARDS.md) · [现网抓包手册](../../../docs/agents/live-capture-playbook.md) · [领域文档](../../../docs/agents/domain.md)
- 复用底座：[session-base.mjs](../../../extension/transports/session-base.mjs) · [contract-adapter.mjs](../../../extension/contract-adapter.mjs) · [session.mjs](../../../extension/session.mjs) · [environment.mjs](../../../extension/environment.mjs)

> **架构红线**：**严禁修改 `extension/meta-session-transport.mjs`**。所有主页域传输逻辑必须新建于 `extension/transports/page-session-transport.mjs`，密码本地加密独立于 `extension/transports/password-envelope.mjs`，并在 `extension/environment.mjs` 路由组合。

## 实施范围

### 1. 契约适配器与外置契约配置（`extension/contract-adapter.mjs`、`extension/config/session-contracts.json`）

- 新增并导出 `PAGE_SESSION_OPERATIONS`（包含：`listPages`、`readPageAdminPermissions`、`resolvePageTargetUser`、`switchPageProfile`、`reauthPagePassword`、`invitePagePersonalAdmin`、`cancelPageAdminInvite`、`removePagePersonalAdmin`）；
- 在 `sessionOperations` 与 `extension/config/session-contracts.json` 的 `reads` 双向对称登记 2 项已现网验活只读主页契约：
  1. `listPages`：`GET`，`strategy: 'graph'`，`apiVersion: 'v18.0'`，`path: ['me', 'accounts']`，`token: 'EAAI'`，`fallbackTokens: ['EAAB']`；
  2. `readPageAdminPermissions`：`GET`，`strategy: 'ssr-preload'`，`apiVersion: 'v18.0'`，`path: ['settings']`；
- 确认 `7549643858456643`（DSH-3 实测退役的 `CometProfilePlusAdminPermissionsRootQuery`）保留于 `RETIRED_DOC_IDS`；
- **合规红线（`CODING_STANDARDS.md` §4.1 & `live-capture-playbook.md` §1）**：未完成最小现网写 HAR 验活的主页写/辅助读 `doc_id` **严禁写入 `extension/config/session-contracts.json`**，真实模式下未验活写操作默认 fail-closed 返回 `CONTRACT_UNCONFIGURED`。

### 2. WebCrypto 本地密码加密信封与受控记住密码（`extension/transports/password-envelope.mjs`）

- 使用 WebCrypto（`SubtleCrypto`）实现纯本地 `#PWD_BROWSER:5:<ts>:<base64>` 加密信封生成器 `encryptPasswordEnvelope`：
  - 使用 `credentials: 'omit'`（无 Cookie）从 Meta 登录页/配置拉取最新公钥 `publicKey` 与 `keyId`（支持注入 `fetchImpl` 便于单测）；
  - 每次生成随机 32 字节一次性 AES-256-GCM 密钥与时间戳 AAD 完成密封，加密完成后立即对明文编码缓冲与临时密钥缓冲执行 `fill(0)` 清零；
- 实现受控「记住密码」独立存储封装 `createRememberedPasswordStore({ storageArea, accountId })`：
  - 仅使用独立私有本地存储键 `page.auth.remembered-password.v1.<accountId>`，提供 `load`、`save`、`clear`；
  - 严禁将记住的密码写入 `batch-queue`、`localStorage` 流水或 `session-diagnostics.mjs` 白名单诊断。

### 3. 主页域会话传输与环境路由（`extension/transports/page-session-transport.mjs`、`extension/environment.mjs`）

- 基于 `extension/transports/session-base.mjs` 实现 `createPageSessionTransport({ sessionProvider, fetchImpl, encryptPassword })`，所有 handler 严禁裸 `throw`，统一归一化为标准 `Failure` 并写入白名单诊断：
  - **`listPages`**：
    - 复用 `normalizePageInfo` 执行完整游标分页至末页（彻底消除 200 条静默截断，异常分页或游标循环一律 fail-closed）；
    - **立即剥离每条主页的 `access_token`（永不返回给 UI、永不落盘或进诊断）**；
    - 分列保留 `pageInternalId`（`id`）与 `profileId`（`additional_profile_id`），支持可选 `pageIds` / `bmIds` 过滤；
  - **`readPageAdminPermissions`**：
    - 请求 `https://www.facebook.com/settings/?tab=profile_access` 文档 HTML（必要时按 `switchPageProfile` 上下文），解析 DSH-3 实测 Relay SSR preload `result.data.viewer.actor`；
    - 分列保留 `profile_business_id` 与 `delegate_page.pageID`（绝不互相覆盖）；
    - 合并 `core_app_direct_admins_and_invites` 与 `core_app_admins_for_additional_profile`，按 `admin_or_invitee_id` / `user.id` 去重（禁止按数组下标对齐）；
    - 读取 `outgoing_core_app_admin_invites` 等待处理容器（严禁假设 `profile_admin_invite_id` 必然存在）、合作 BM（`delegate_page.agency_businesses_with_permitted_tasks`）与归属 BM（`additional_profile_owning_business` / `delegate_page.owner_business`）；
    - 四处 `page_info` 任一 `has_next_page !== false` 或缺失/畸形时显式返回 `complete: false`（fail-closed）；
  - **6 项契约驱动写/辅助读处理器（零硬编码 `doc_id`）**：
    - `resolvePageTargetUser`、`switchPageProfile`、`reauthPagePassword`（仅 `reauth_is_successful === true` 判成功）、`invitePagePersonalAdmin`（仅 `is_invite_sent === true` 判成功）、`cancelPageAdminInvite`、`removePagePersonalAdmin`；
    - 统一将 `2136001` / `challenge_type === 'reauth'` 映射为 `SECURITY_CHALLENGE`。
- **`extension/environment.mjs`**：路由组合 `BM_SESSION_OPERATIONS`、`PAGE_SESSION_OPERATIONS` 与默认像素传输，保持 V1 通道隔离与 `CONFIG_UNAVAILABLE` fail-closed 语义不变。

### 4. 个人作用域支持（`extension/session.mjs`）

- 新增 `derivePersonalContext`、`contextForPersonal()` 与 `adapterForPersonal()`（作用域 `mode + accountId + PERSONAL`），具备独立平台暂停门禁与账号切换失效校验；`verify()` 成功时同步清理 `PERSONAL` 的 `.verification` 暂停态，不影响 V1 `session.adapter`、`adapterForBm` 与 `adapterForAccount`。

### 5. 新增单元测试 `tests/page-transport-and-crypto.test.mjs`

- 校验 `RETIRED_DOC_IDS` 拦截 `7549643858456643`、`session-contracts.json` 仅启用 2 项已验活主页只读且未验活写操作 fail-closed；
- 校验 `encryptPasswordEnvelope` 无 Cookie 拉取公钥、`#PWD_BROWSER:5` 信封格式、明文清零与 `createRememberedPasswordStore` 隔离读写/清除；
- 校验 `listPages` 完整多页翻页（>200 条）、剥离 `access_token`、异常分页 fail-closed；
- 校验 `readPageAdminPermissions` DSH-3 SSR preload 解析、双轨 ID 分列、双管理员集合按 ID 去重、`has_next_page: true` fail-closed；
- 校验 6 项合成写/辅助读处理器、`is_invite_sent !== true` 不得伪造成功、`2136001` 熔断、无裸 `throw`、脱敏诊断零泄露及 `adapterForPersonal()` 作用域隔离。

## 验收标准与门禁命令

- 执行 `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`，退出码为 `0`（静态门禁 3 项全 PASS 且 `findings: 0`，全部既有与新增单元测试 100% 通过）。
- 交付时将变更文件清单与单测门禁输出追加至本票 `## Comments

### 实施交付与门禁验收（2026-12-01）

- **变更文件清单**：
  - [extension/contract-adapter.mjs](../../../extension/contract-adapter.mjs)：新增并导出 `PAGE_SESSION_OPERATIONS`（8 项主页操作）；在 `sessionOperations` 仅新增 `listPages`、`readPageAdminPermissions`；确认 `7549643858456643` 保留于 `RETIRED_DOC_IDS`。
  - [extension/config/session-contracts.json](../../../extension/config/session-contracts.json)：仅双向登记 `listPages` 与 `readPageAdminPermissions` 两项已现网验活只读主页契约，未验活写/辅助读操作保持未配置（`CONTRACT_UNCONFIGURED`）。
  - [extension/transports/password-envelope.mjs](../../../extension/transports/password-envelope.mjs)：新建纯本地 WebCrypto（AES-256-GCM + NaCl sealed box）加密信封生成器 `encryptPasswordEnvelope`（`credentials: 'omit'` 无 Cookie 拉取公钥，加密后立即清零明文与密钥缓冲）及独立私有键存储 `createRememberedPasswordStore`（`page.auth.remembered-password.v1.<accountId>`）。
  - [extension/transports/page-session-transport.mjs](../../../extension/transports/page-session-transport.mjs)：新建主页域会话传输 `createPageSessionTransport` 与 `extractPageAdminPermissionsPreload`，实现 `listPages` 完整游标分页与 `access_token` 剥离、`readPageAdminPermissions` DSH-3 SSR preload 解析与四处 `page_info` fail-closed，以及 6 项零硬编码 `doc_id` 契约驱动写/辅助读处理器（`2136001` 映射 `SECURITY_CHALLENGE`、无裸 `throw`、白名单脱敏诊断）。
  - [extension/environment.mjs](../../../extension/environment.mjs)：组合路由 `BM_SESSION_OPERATIONS`、`PAGE_SESSION_OPERATIONS` 与默认像素传输。
  - [extension/session.mjs](../../../extension/session.mjs)：新增 `derivePersonalContext`、`contextForPersonal()` 与 `adapterForPersonal()`（作用域 `mode + accountId + PERSONAL`），并在 `verify()` 成功时同步清理 `PERSONAL` 的 `.verification` 暂停态。
  - [tests/page-transport-and-crypto.test.mjs](../../../tests/page-transport-and-crypto.test.mjs)：新增完整单元测试（含真实 X25519 + AES-GCM 解密往返验证、>200 条分页与剥离 `access_token`、DSH-3 preload 解析与去重、6 项合成写/辅助读处理器与 `PERSONAL` 作用域隔离）。
  - 未修改 `extension/meta-session-transport.mjs` 与 `extension/config/fixture.json`。
- **门禁命令**：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
  - 静态门禁扫描：`[PASS]`（`doc_id` 零硬编码 `findings: 0`、契约漂移 `findings: 0`、脱敏泄漏 `findings: 0`）
  - 全量单元测试：`[PASS]`（`tests 386`, `pass 386`, `fail 0`）
  - 退出码：`0``。

## Comments

### 实施交付与门禁验收（2026-12-01）

- **变更文件清单**：
  - [extension/contract-adapter.mjs](../../../extension/contract-adapter.mjs)：新增并导出 `PAGE_SESSION_OPERATIONS`（8 项主页操作）；在 `sessionOperations` 仅新增 `listPages`、`readPageAdminPermissions`；确认 `7549643858456643` 保留于 `RETIRED_DOC_IDS`。
  - [extension/config/session-contracts.json](../../../extension/config/session-contracts.json)：仅双向登记 `listPages` 与 `readPageAdminPermissions` 两项已现网验活只读主页契约，未验活写/辅助读操作保持未配置（`CONTRACT_UNCONFIGURED`）。
  - [extension/transports/password-envelope.mjs](../../../extension/transports/password-envelope.mjs)：新建纯本地 WebCrypto（AES-256-GCM + NaCl sealed box）加密信封生成器 `encryptPasswordEnvelope`（`credentials: 'omit'` 无 Cookie 拉取公钥，加密后立即清零明文与密钥缓冲）及独立私有键存储 `createRememberedPasswordStore`（`page.auth.remembered-password.v1.<accountId>`）。
  - [extension/transports/page-session-transport.mjs](../../../extension/transports/page-session-transport.mjs)：新建主页域会话传输 `createPageSessionTransport` 与 `extractPageAdminPermissionsPreload`，实现 `listPages` 完整游标分页与 `access_token` 剥离、`readPageAdminPermissions` DSH-3 SSR preload 解析与四处 `page_info` fail-closed，以及 6 项零硬编码 `doc_id` 契约驱动写/辅助读处理器（`2136001` 映射 `SECURITY_CHALLENGE`、无裸 `throw`、白名单脱敏诊断）。
  - [extension/environment.mjs](../../../extension/environment.mjs)：组合路由 `BM_SESSION_OPERATIONS`、`PAGE_SESSION_OPERATIONS` 与默认像素传输。
  - [extension/session.mjs](../../../extension/session.mjs)：新增 `derivePersonalContext`、`contextForPersonal()` 与 `adapterForPersonal()`（作用域 `mode + accountId + PERSONAL`），并在 `verify()` 成功时同步清理 `PERSONAL` 的 `.verification` 暂停态。
  - [tests/page-transport-and-crypto.test.mjs](../../../tests/page-transport-and-crypto.test.mjs)：新增完整单元测试（含真实 X25519 + AES-GCM 解密往返验证、>200 条分页与剥离 `access_token`、DSH-3 preload 解析与去重、6 项合成写/辅助读处理器与 `PERSONAL` 作用域隔离）。
  - 未修改 `extension/meta-session-transport.mjs` 与 `extension/config/fixture.json`。
- **门禁命令**：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
  - 静态门禁扫描：`[PASS]`（`doc_id` 零硬编码 `findings: 0`、契约漂移 `findings: 0`、脱敏泄漏 `findings: 0`）
  - 全量单元测试：`[PASS]`（`tests 386`, `pass 386`, `fail 0`）
  - 退出码：`0`
