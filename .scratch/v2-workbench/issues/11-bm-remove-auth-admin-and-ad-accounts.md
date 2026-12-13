# 11 BM 管理：删除授权（删除管理员与删除广告账户）

Status: ready-for-agent
Blocked by: 10

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（User Stories 13–15、`4.4 BM 删除授权`、`4.7 分级防风控串行节奏与单批上限`）
- 现网实测与规范：[BM 人员与邀请列表契约](../../bm-management/contracts.md) · [CODING_STANDARDS.md](../../../CODING_STANDARDS.md) · [领域文档](../../../docs/agents/domain.md)
- 前置模块：[10-bm-workbench-list-connect-and-invite.md](10-bm-workbench-list-connect-and-invite.md) · `extension/features/bm-workbench.mjs` · `extension/features/bm-management.mjs`

## 实施范围

### 1. 扩展 BM 管理域模型（`extension/features/bm-workbench.mjs`）

- **单 BM 准入约束**：「删除授权」仅在勾选**单个 BM** 时可用；未选或多选 BM 时明确提示并禁用进入。
- **页签 1 · `删除管理员`（`bm_remove_member`）**：
  - 按需拉取目标 BM 的 `listBmPeopleAndInvites`（若 `complete !== true`，显式提示分页未完整，禁止静默当作全量）；
  - 合并展示正式成员（`BusinessUser` → `removeBmMember`）与待处理邀请（`BusinessRoleRequest` → `cancelBmInvite`），并支持按名称 / ID / 邮箱搜索；
  - **当前账号三重保护 `isCurrentAccountMember(row, context)`**：通过成员 UID / `isSelf`·账号名 / 邮箱三重校验识别当前操作员账号，打标「当前账号」，在 UI 强制禁用勾选且在域模型提交前二次拦截；
  - 对 `is_last_mv4b_key_admin === true` 或 `can_viewer_remove_result === false` 的记录打标不可移除并禁止勾选；
  - 串行队列约束：单批上限 **`≤ 15` 项**、随机间隔 **`5–12 秒`**；每项 `beforeSubmit` 重新校验当前 FB 账号未发生切换且未触发平台暂停；写后回查确认成员/邀请已移出。
- **页签 2 · `删除广告账户`（`bm_remove_ad_account`）**：
  - 按需拉取目标 BM 的 `listBmAdAccounts`；
  - 严格区分 `ownership === 'owned'`（打标「本 BM 自有资产 · 不可移出」，UI 强制禁用勾选且域模型提交前二次拦截）与 `ownership === 'client'`（共享访问权限，允许勾选移出）；
  - 支持按广告账户名称 / ID 搜索、每项 `beforeSubmit` 账号切换校验及写后回查确认移除。
- **持久化队列回挂**：扩展 `reattachPersistedQueues()`，启动核验后同步回挂 `bm_remove_member` 与 `bm_remove_ad_account` 持久化批次至 `props.opsQueue`。

### 2. 扩展 BM 管理视图（`extension/features/bm-management.mjs`）

- 接管「删除授权」动作入口，构建包含 `删除管理员` 与 `删除广告账户` 两个页签的右侧抽屉；
- 实现抽屉内实时搜索与清晰的语义徽章（「当前账号」「待处理邀请」「本 BM 自有资产」「共享访问权限」）；
- **强制二次确认门禁**：两类删除在确认提交前必须展示二次确认步骤/弹窗（明确列出目标 BM、操作类型与待移除项数量），未确认前零写请求、零入队。

### 3. 新增单元测试 `tests/bm-remove-auth.test.mjs`

- 验证「删除授权」仅允许单个 BM 进入；
- 验证 `删除管理员` 正确合并成员与待处理邀请并分别路由至 `removeBmMember` / `cancelBmInvite`；
- 验证当前账号三重保护（UI 禁选 + 绕过 UI 直接调用域模型提交时被强制拦截）、`is_last_mv4b_key_admin` 拦截、以及 `> 15` 项拦截与 `5–12s` 间隔；
- 验证 `删除广告账户` 区分 `owned`（禁选 + 提交拦截）与 `client`（正常移除 + 回查）；
- 验证强制二次确认门禁，以及串行执行中途切号触发 `beforeSubmit` 立即熔断暂停。

## 验收标准与门禁命令

- 执行 `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`，退出码为 `0`（静态门禁 3 项全 PASS 且 `findings: 0`，全部既有与新增单元测试 100% 通过）。
- 交付时将变更文件清单与单测门禁输出追加至本票 `## Comments`。

## Comments

- **实施交付（2026-12-01）**：
  - 修改文件：
    - `extension/features/bm-workbench.mjs`：导出 `BM_REMOVE_MEMBER_MAX_ITEMS`、`BM_REMOVE_AD_ACCOUNT_MAX_ITEMS`、`isCurrentAccountMember`、`classifyBmRemovablePerson`、`filterBmPeopleAndInvites`、`classifyBmRemovableAdAccount`、`filterBmAdAccounts`；完善 `validateRemoveAuthSelection` 单 BM 校验；新增 `bm_remove_member` 与 `bm_remove_ad_account` 串行队列（5–12s/≤15 项与 2–5s/≤50 项、`beforeSubmit` 切号/平台暂停熔断与写后回查确认消失/移除）、`loadBmPeopleAndInvites`、`reviewBmRemoveMembers`、`confirmBmRemoveMembers`、`loadBmAdAccounts`、`reviewBmRemoveAdAccounts`、`confirmBmRemoveAdAccounts` 及 `reattachPersistedQueues()` 同步回挂。
    - `extension/features/bm-management.mjs`：接管 `#bm-action-remove-auth` 按钮，实现包含「删除管理员」与「删除广告账户」双页签、实时搜索、分页未完整告警、语义徽章（「当前账号」「待处理邀请」「本 BM 自有资产 · 不可移出」「共享访问权限」）及强制二次确认步骤的右侧抽屉。
  - 新增文件：
    - `tests/bm-remove-auth.test.mjs`：覆盖单 BM 准入、当前账号三重校验与域模型二次拦截、不可移除保护、分页未完整告警、成员与邀请合并路由、5–12s 串行间隔与 `>15` 拦截、`owned` vs `client` 区分、强制二次确认门禁、切号熔断、持久化回挂及 fixture 端到端联动（8 项新增单测）。
  - 边界核查：未修改 `extension/config/fixture.json`、`extension/meta-session-transport.mjs`、`qa/*`、`extension/features/bm-fixtures.mjs` 与 `extension/features/bm-management.contracts.json`。
  - 门禁验证结果（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`）：
    - `[PASS] doc_id 零硬编码扫描 (55 ms, findings: 0)`
    - `[PASS] 契约漂移扫描 (1 ms, findings: 0)`
    - `[PASS] 脱敏泄漏扫描 (57 ms, findings: 0)`
    - `全量单元测试：tests 380 / pass 380 / fail 0`
    - `门禁汇总：PASS | exit=0 | 失败项：0`
