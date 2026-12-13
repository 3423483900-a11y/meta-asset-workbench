# 15 主页管理：管理员列表、撤销待处理授权与纯本地变更流水

Status: ready-for-agent
Blocked by: 14

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（User Stories 20、`4.5 主页管理与个人授权`）
- 现网实测与规范：[公共主页访问权限契约](../../page-management/contracts.md) · [CODING_STANDARDS.md](../../../CODING_STANDARDS.md)
- 前置模块：[14-page-workbench-list-and-bulk-auth.md](14-page-workbench-list-and-bulk-auth.md) · `extension/features/page-workbench.mjs` · `extension/features/page-management.mjs`

## 实施范围

### 1. 扩展主页管理域模型（`extension/features/page-workbench.mjs`）

- **`loadPageAdminRoster(pageId)`**：
  - 按需调用 `readPageAdminPermissions`，分列保留主页公开 ID（`profileId` / `profile_business_id`）与内部 ID（`pageInternalId` / `delegate_page.pageID`）；
  - 返回四段结构：已有个人管理员、待处理授权邀请（`outgoing_core_app_admin_invites` 等）、合作 BM（`agency_businesses_with_permitted_tasks`）与归属 BM；
  - 若 `complete !== true`，显式返回分页未完整告警（`warning`），禁止静默将残缺数据当作全量；
- **`cancelPendingPageInvite`（撤销待处理授权）**：
  - 校验待处理邀请具备可用取消标识（遵循 DSH-3 结论：严禁臆测 `profile_admin_invite_id` 必然存在，缺失可用 ID 时 fail-closed 报错）；
  - 确认后调用 `cancelPageAdminInvite` 撤销，成功时写入纯本地脱敏流水并刷新名册；
- **纯本地脱敏权限变更流水管理**：
  - 支持按 `mode + accountId` 隔离读取、关键词搜索、按操作结果筛选与显式清空（所有流水条目严禁包含密码、Cookie、Token 或原始密文）。

### 2. 扩展「授权」抽屉双审计页签（`extension/features/page-management.mjs`）

- 接管「授权」抽屉的 **「管理员列表」** 与 **「权限变更记录」** 两个页签：
  - **页签 2 · `管理员列表`**：支持在多选主页时切换目标主页按需读取；清晰展示个人管理员（含 `is_pending_removal` / `can_viewer_remove_admin` 状态徽章）、待处理授权（提供「撤销邀请」入口并弹出二次确认）、合作 BM 及归属 BM，以及分页未完整告警条；
  - **页签 3 · `权限变更记录`**：展示纯本地保存的脱敏操作流水（时间、目标主页、操作类型、受权方摘要、状态），支持搜索、筛选与二次确认清空。

### 3. 新增单元测试 `tests/page-roster-and-audit.test.mjs`

- 验证按需读取四段名册、双轨 ID 独立保留与 `complete: false` 告警；
- 验证待处理授权撤销（含缺失取消标识 fail-closed、二次确认门禁与写后流水落盘）；
- 验证纯本地脱敏权限变更流水的 `mode + accountId` 隔离、搜索筛选、清空门禁及零密码/零凭证校验。

## 验收标准与门禁命令

- 执行 `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`，退出码为 `0`（静态门禁 3 项全 PASS 且 `findings: 0`，全部既有与新增单元测试 100% 通过）。
- 交付时将变更文件清单与单测门禁输出追加至本票 `## Comments

### 实施交付与门禁验收（2026-12-01）

- **变更文件清单**：
  - [extension/features/page-workbench.mjs](../../../extension/features/page-workbench.mjs)：新增 `loadPageAdminRoster(pageId, { signal })`（按需调用 `readPageAdminPermissions`，分列保留 `profileId` / `profile_business_id` 与 `pageInternalId` / `delegatePageId` 双轨 ID 并在错配时 fail-closed，返回四段结构 `admins` / `pendingInvites` / `partnerBms` / `owningBusiness`，`complete !== true` 时显式返回分页未完整 `warning`）、新增 `cancelPendingPageInvite({ pageInternalId, profileId, pageName, invite, signal })`（遵循 DSH-3 结论严禁臆测 `profile_admin_invite_id`，缺失可用 `inviteId` 或 `cancellable === false` 时 fail-closed 返回 `INVITE_NOT_CANCELLABLE`，撤销成功后写入 `action: 'cancel_page_invite'` 纯本地脱敏流水并刷新名册）、完善 `createPageAuditLogStore` 关键词搜索、状态/操作类型筛选及按 `mode + accountId` 隔离清空（严禁含密码、Cookie、Token）。
  - [extension/features/page-management.mjs](../../../extension/features/page-management.mjs)：接管 `openAuthDrawer` 内「管理员列表（`#page-auth-tab-roster`）」与「权限变更记录（`#page-auth-tab-audit`）」两个页签；前者支持多选主页下拉切换按需加载与刷新、双轨 ID 展示、分页未完整告警条、个人管理员 `isPendingRemoval` / `canViewerRemoveAdmin` 等状态徽章、待处理授权二次确认撤销及不可撤销项禁用注明原因、合作 BM 与归属 BM 展示；后者展示当前作用域纯本地脱敏操作流水表格，支持关键词搜索、状态与操作类型筛选及带二次确认的「清空本地记录」，同时保留 `tabRenderers` 挂载点兼容。
  - [tests/page-roster-and-audit.test.mjs](../../../tests/page-roster-and-audit.test.mjs)：新增 5 组单元测试，覆盖四段名册按需读取、双轨 ID 独立保留与错配阻断、`complete: false` 告警、DSH-3 缺失标识 fail-closed、撤销邀请二次确认与流水落盘、`mode + accountId` 隔离、多维筛选与清空门禁及零凭证脱敏校验。
  - 未修改 `extension/config/fixture.json`、`extension/meta-session-transport.mjs`、`extension/features/page-fixtures.mjs` 与 `qa/*`。
- **门禁命令**：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
  - 静态门禁扫描：`[PASS]`（`doc_id` 零硬编码扫描 `findings: 0`、契约漂移扫描 `findings: 0`、脱敏泄漏扫描 `findings: 0`）
  - 全量单元测试：`[PASS]`（`tests 401`, `pass 401`, `fail 0`）
  - 退出码：`0``。

## Comments

### 实施交付与门禁验收（2026-12-01）

- **变更文件清单**：
  - [extension/features/page-workbench.mjs](../../../extension/features/page-workbench.mjs)：新增 `loadPageAdminRoster(pageId, { signal })`（按需调用 `readPageAdminPermissions`，分列保留 `profileId` / `profile_business_id` 与 `pageInternalId` / `delegatePageId` 双轨 ID 并在错配时 fail-closed，返回四段结构 `admins` / `pendingInvites` / `partnerBms` / `owningBusiness`，`complete !== true` 时显式返回分页未完整 `warning`）、新增 `cancelPendingPageInvite({ pageInternalId, profileId, pageName, invite, signal })`（遵循 DSH-3 结论严禁臆测 `profile_admin_invite_id`，缺失可用 `inviteId` 或 `cancellable === false` 时 fail-closed 返回 `INVITE_NOT_CANCELLABLE`，撤销成功后写入 `action: 'cancel_page_invite'` 纯本地脱敏流水并刷新名册）、完善 `createPageAuditLogStore` 关键词搜索、状态/操作类型筛选及按 `mode + accountId` 隔离清空（严禁含密码、Cookie、Token）。
  - [extension/features/page-management.mjs](../../../extension/features/page-management.mjs)：接管 `openAuthDrawer` 内「管理员列表（`#page-auth-tab-roster`）」与「权限变更记录（`#page-auth-tab-audit`）」两个页签；前者支持多选主页下拉切换按需加载与刷新、双轨 ID 展示、分页未完整告警条、个人管理员 `isPendingRemoval` / `canViewerRemoveAdmin` 等状态徽章、待处理授权二次确认撤销及不可撤销项禁用注明原因、合作 BM 与归属 BM 展示；后者展示当前作用域纯本地脱敏操作流水表格，支持关键词搜索、状态与操作类型筛选及带二次确认的「清空本地记录」，同时保留 `tabRenderers` 挂载点兼容。
  - [tests/page-roster-and-audit.test.mjs](../../../tests/page-roster-and-audit.test.mjs)：新增 5 组单元测试，覆盖四段名册按需读取、双轨 ID 独立保留与错配阻断、`complete: false` 告警、DSH-3 缺失标识 fail-closed、撤销邀请二次确认与流水落盘、`mode + accountId` 隔离、多维筛选与清空门禁及零凭证脱敏校验。
  - 未修改 `extension/config/fixture.json`、`extension/meta-session-transport.mjs`、`extension/features/page-fixtures.mjs` 与 `qa/*`。
- **门禁命令**：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
  - 静态门禁扫描：`[PASS]`（`doc_id` 零硬编码扫描 `findings: 0`、契约漂移扫描 `findings: 0`、脱敏泄漏扫描 `findings: 0`）
  - 全量单元测试：`[PASS]`（`tests 401`, `pass 401`, `fail 0`）
  - 退出码：`0`
