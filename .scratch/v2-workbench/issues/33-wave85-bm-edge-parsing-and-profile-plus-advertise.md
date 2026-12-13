# 33 Wave 8.5 BM 人员顶层 `edge.*` 列解析、审批态透传与现代 `PROFILE_PLUS_ADVERTISE` 判定

Status: ready-for-agent
Blocked by: 32

## 背景与上游依据

- 本票源自 Wave 8 实机复测遗留双问题与 100% 只读定向探针报告：[Wave 8.5 实机定向探针报告](../wave85-live-diagnosis.md)。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则)。
- **实机根因定论**：
  1. `BizKitSettingsPeopleTableListPaginationQuery`（`28178642815148308`）在扩展现有基线请求下已经内联返回全部列字段，但字段挂在 **`edge` 顶层**（`edge.nameColumn`、`edge.roleColumn`、`edge.statusColumn`、`edge.actionsColumn`、`edge.userInfoForSelection`、`edge.bulkUpdatePermissionsData`），而 `edge.node` 仅含 `["__typename", "id"]`；同时 `classifyBmRemovablePerson` 未透传 `hasAdminRemovalUnderIntegrityReview` / `pendingBusinessSars`，也未识别 `can_viewer_remove_result: { did_pass_policy: false }` 对象形态。
  2. 现代 `PROFILE_PLUS` 主页在 `GET /v18.0/me/accounts` 返回的 `tasks` 枚举为 `PROFILE_PLUS_ADVERTISE`（而非旧版 `ADVERTISE`），导致 `normalizePageListRow` 将 28 颗正常可投主页全部误判为 `no-ad-permission`（`无广告权限`）。

---

## 实施范围

### 1. 修复 BM 人员列表 `edge.*` 顶层列字段解析（`extension/transports/bm-session-transport.mjs`）

- 定位 `normalizeBmPersonEdge(edge)`（L320–L404）：
  1. 新增列对象提取 helper `pickCol = key => (isPlainObject(node[key]) ? node[key] : (isPlainObject(edge?.[key]) ? edge[key] : {}))`，依次提取 `roleColumn`、`nameColumn`、`statusColumn`、`actionsColumn`、`userInfoForSelection`、`bulkUpdatePermissionsData`（同时兼容历史 `edge.node.*` 与现网 `edge.*` 结构）。
  2. `name` 提取补充 `[cleanString(nameCol.firstName), cleanString(nameCol.lastName)].filter(Boolean).join(' ')` 兜底。
  3. 补充提取 `userId`（`cleanString(node.userId) || cleanString(userInfo.user_id) || cleanString(nameCol.user_id) || cleanString(actionsCol.user_id) || ''`，不覆盖 `id` / `businessUserID`）。
  4. `pendingBusinessSars` 兼容读取 `statusCol.pending_business_sars`、`actionsCol.pending_business_sars`、`node.pending_business_sars`、`edge?.pending_business_sars`（取首个非空数组，否则 `[]`）。
  5. `hasAdminRemovalUnderIntegrityReview` 兼容读取 `statusCol` / `actionsCol` / `node` / `edge` 下的 `has_admin_removal_under_integrity_review`，且当 `pendingBusinessSars` 中存在 `action_type === 'BUSINESS_REMOVE_USER'` 时亦判为 `true`。
  6. `canViewerRemoveResult`、`isLastMv4bKeyAdmin`、`isInvitationCancellable` 同步补齐 `statusCol` / `actionsCol` / `node` 回退。
  7. **严禁新增** `__dyn`、`__csr` 等重量级指纹参数，保持现有基线请求最小化。

### 2. 修复 BM 移除人员分类器丢失审批态字段及对象形态策略判定（`extension/features/bm-workbench.mjs`）

- 定位 `classifyBmRemovablePerson(row, context)`（L599–L684）：
  1. 规范化 `pendingBusinessSars = Array.isArray(row?.pendingBusinessSars) ? row.pendingBusinessSars : (Array.isArray(row?.pending_business_sars) ? row.pending_business_sars : [])`；
  2. 计算 `hasAdminRemovalUnderIntegrityReview = Boolean(row?.hasAdminRemovalUnderIntegrityReview === true || row?.has_admin_removal_under_integrity_review === true || pendingBusinessSars.some(sar => String(sar?.action_type ?? '').trim() === 'BUSINESS_REMOVE_USER'))`；
  3. 识别 `canViewerRemoveBlocked = canViewerRemoveResult === false || (Boolean(canViewerRemoveResult) && typeof canViewerRemoveResult === 'object' && canViewerRemoveResult.did_pass_policy === false)`；
  4. 拦截优先级严格保持：
     - ① `isCurrentAccount` → `removable = false`, `blockCode = 'SELF_REMOVAL_BLOCKED'`, `blockReason = '当前账号受保护，禁止移除自身'`；
     - ② `isLastMv4bKeyAdmin` → `removable = false`, `blockCode = 'LAST_KEY_ADMIN_PROTECTED'`, `blockReason = '最后一位关键管理员，不可移除'`；
     - ③ `kind === 'member' && hasAdminRemovalUnderIntegrityReview` → `removable = false`, `blockCode = 'ADMIN_REMOVAL_UNDER_INTEGRITY_REVIEW'`, `blockReason = '该成员已有待审批移除请求（审批移除中）'`；
     - ④ `kind === 'member' && canViewerRemoveBlocked` → `removable = false`, `blockCode = 'REMOVE_NOT_PERMITTED'`, `blockReason = '当前权限不允许移除该成员'`；
     - ⑤ `kind === 'invite' && (canViewerRemoveBlocked || isInvitationCancellable === false)` → `removable = false`, `blockCode = 'INVITE_NOT_CANCELLABLE'`, `blockReason = '该待处理邀请不可取消'`；
     - ⑥ `!targetId` → `removable = false`, `blockCode = 'INVALID_TARGET'`, `blockReason = '缺少有效记录编号，不可操作'`；
  5. 返回冻结对象显式透传 `hasAdminRemovalUnderIntegrityReview` 与 `pendingBusinessSars: Object.freeze([...pendingBusinessSars])`。
- 核查 `extension/features/bm-management.mjs` `openRemoveAuthDrawer` 对 `isIntegrityReviewRemovalPending(row)` 与 `!row.removable` 的交互展示（`L463` 已具备 `!isIntegrityReviewRemovalPending(row)` 守卫，无异常可不改）。

### 3. 修复现代 `PROFILE_PLUS` 主页 `tasks` 广告投放权限判定（`extension/transports/page-session-transport.mjs` + `extension/features/page-management.mjs`）

- `extension/transports/page-session-transport.mjs` `normalizePageListRow(row)`（L198–L201）：
  - 将 `!tasks.includes('ADVERTISE')` 升级为：
    ```js
    const hasAdvertiseTask = tasks.includes('ADVERTISE') || tasks.includes('PROFILE_PLUS_ADVERTISE');
    ```
    仅当 `tasks.length > 0 && !hasAdvertiseTask` 时才判定为 `adsEligibility = 'no-ad-permission'`；
  - 将 `adsEligibilityReason` 更新为 `'当前账号对该主页缺少广告投放权限（ADVERTISE / PROFILE_PLUS_ADVERTISE）'`。
- `extension/features/page-management.mjs` `eligibilityTitle`（L40）：
  - 同步更新 `no-ad-permission` 默认提示为 `'当前账号对该主页缺少 ADVERTISE / PROFILE_PLUS_ADVERTISE 广告投放权限'`。
- 保持 `mergePageAdsEligibility` 优先级（`restricted` > `unpublished` / `no-ad-permission` > `eligible`）及异步非阻塞回填架构不变，且**严禁出现「速推」字样**。

### 4. 回归测试与全量门禁

- 新增 `tests/wave85-live-fixes.test.mjs`，覆盖：
  1. `handleListBmPeopleAndInvites` / `normalizeBmPersonEdge` 解析现网 `edge.*` 顶层列结构（`edge.node` 仅含 `__typename` + `id`）与历史 `node.*` 向后兼容；
  2. `loadBmPeopleAndInvites` → `classifyBmRemovablePerson` → `reviewBmRemoveMembers` → `openRemoveAuthDrawer` 端到端链路：验证姓名/邮箱/角色完整回显、当前账号保护、`hasAdminRemovalUnderIntegrityReview` 透传与禁选及 `审批移除中` 徽章、`can_viewer_remove_result: { did_pass_policy: false }` 阻断；
  3. `normalizePageListRow` + `mergePageAdsEligibility` 验证 `PROFILE_PLUS_ADVERTISE`（`可投放`）、仅 `PROFILE_PLUS_MODERATE`（`无广告权限`）、`VANILLA_RESTRICTED` / `APPEAL_REJECTED`（`投放受限`）与 `is_published: false`（`未发布`）。

---

## 兼容性与安全红线

- **仅允许修改**：`extension/transports/bm-session-transport.mjs`、`extension/features/bm-workbench.mjs`、`extension/transports/page-session-transport.mjs`、`extension/features/page-management.mjs`、`tests/*.test.mjs` 与本票 `## Comments`。
- **严禁修改**：`extension/meta-session-transport.mjs`、`extension/session-provider.mjs`、`extension/config/session-contracts.json`、`extension/contract-adapter.mjs`、广告账户写逻辑、`extension/shell.css`、`extension/ui/*`。
- **验收门禁**：
  1. 轻量单测：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
  2. 全量门禁（需 `BypassSandbox: true`）：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
  - 退出码必须为 `0`（5 类静态门禁 `findings: 0`，全量单元测试 `fail 0` / `skip 0` / `cancelled 0`，9/9 Chrome 隔离 QA 全绿）。
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节下（禁止重复 `## Comments` 标题），并以 **Markdown** 输出交付报告。

## Comments

### 交付记录（Wave 8.5 BM 人员顶层 `edge.*` 列解析、审批态透传与现代 `PROFILE_PLUS_ADVERTISE` 判定）

- **变更文件清单**：
  - `extension/transports/bm-session-transport.mjs`（`normalizeBmPersonEdge`）：
    1. 新增 `pickCol` 兼容读取 `edge.node.*` 与现网 `edge.*` 顶层列对象（`roleColumn`、`nameColumn`、`statusColumn`、`actionsColumn`、`userInfoForSelection`、`bulkUpdatePermissionsData`）；
    2. 补充 `name` 的 `firstName + lastName` 兜底，并提取 `userId`（不覆盖 `id` / `businessUserID`）；
    3. 兼容从 `statusCol` / `actionsCol` / `node` / `edge` 提取 `pendingBusinessSars` 与 `hasAdminRemovalUnderIntegrityReview`（含 `action_type === 'BUSINESS_REMOVE_USER'` 判定），补齐 `canViewerRemoveResult`、`isLastMv4bKeyAdmin`、`isInvitationCancellable` 回退；未新增 `__dyn` / `__csr` 等指纹参数。
  - `extension/features/bm-workbench.mjs`（`classifyBmRemovablePerson`）：
    1. 规范化并显式透传 `hasAdminRemovalUnderIntegrityReview` 与 `pendingBusinessSars`；
    2. 扩展 `canViewerRemoveBlocked` 兼容 `false` 与 `{ did_pass_policy: false }` 对象形态；
    3. 在 `isCurrentAccount`、`isLastMv4bKeyAdmin` 之后新增 `kind === 'member' && hasAdminRemovalUnderIntegrityReview` 阻断分支（`blockCode: 'ADMIN_REMOVAL_UNDER_INTEGRITY_REVIEW'`，`removable: false`）。
  - `extension/transports/page-session-transport.mjs`（`normalizePageListRow`）与 `extension/features/page-management.mjs`（`eligibilityTitle`）：
    1. 将广告权限判定升级为 `tasks.includes('ADVERTISE') || tasks.includes('PROFILE_PLUS_ADVERTISE')`；
    2. 同步更新 `no-ad-permission` 文案提示，不含「速推」字样，保持 `mergePageAdsEligibility` 优先级与异步回填机制不变。
  - `tests/wave85-live-fixes.test.mjs`：新增 3 组端到端回归测试覆盖上述全部链路。
- **门禁实测摘要**：
  - 轻量门禁 `node scripts/check.mjs --unit-only`：退出码 `0`，5 类静态门禁 `findings: 0`，全量单元测试 `472/472` 通过（`fail 0` / `skip 0` / `cancelled 0`）。
  - 全量门禁 `node scripts/check.mjs`（`BypassSandbox: true`）：退出码 `0`（总耗时 `86062 ms`，失败项 `0`），5 类静态门禁 `findings: 0`，全量单元测试通过，`9/9` Chrome 隔离 QA 全部 `PASS` 且输出 `HTTP(S) 请求 0，脚本错误 0`。
