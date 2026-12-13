# Wave 8.5 残余双问题 100% 只读定向探针报告

> 采集时间：2026-12-03（窗口 A `127.0.0.1:9222`）  
> 脱敏声明：全文已剔除所有真实数字 ID（保留 GraphQL `doc_id`、HTTP/Meta 错误码、任务/状态枚举名与计数）、真实邮箱、真实姓名、真实 BM/主页名称、Cookie、Token、`fb_dtsg` 与 `lsd`。

---

## 一、双 Probe 核心定论表

| Probe | 现象 | 实机根因定论 | 代码定位 | 推荐最优修复方向（`#33`） |
| --- | --- | --- | --- | --- |
| **Probe F** | `BizKitSettingsPeopleTableListPaginationQuery`（`28178642815148308`）返回 `chunkCount: 1` 后人员列表缺姓名/邮箱/角色/`pending_business_sars` | **并非 `@defer` 缺失**。即使扩展基线请求（`chunkCount: 1`，无 `__dyn`/`__csr`）已在 chunk 0 内联返回全部字段，但**字段挂在 `edge` 顶层**（`edge.nameColumn`、`edge.roleColumn`、`edge.statusColumn`、`edge.actionsColumn`、`edge.userInfoForSelection`、`edge.bulkUpdatePermissionsData`），而 `edge.node` 仅含 `["__typename", "id"]`；`normalizeBmPersonEdge` 只读取 `node.*` 忽略了 `edge.*` | `extension/transports/bm-session-transport.mjs:320-404`（`normalizeBmPersonEdge`）及 `extension/features/bm-workbench.mjs:599-684`（`classifyBmRemovablePerson` 透传缺失） | ① 在 `normalizeBmPersonEdge(edge)` 同时兼容读取 `edge.node.*` 与 `edge.*` 顶层列；② 在 `classifyBmRemovablePerson` 透传 `hasAdminRemovalUnderIntegrityReview` / `pendingBusinessSars` 并识别 `{ did_pass_policy: false }` |
| **Probe G** | Re-Test 2 中 DOM 显示 `无广告权限: 33, 未发布: 5`，`投放受限: 0` | **两重原因**：① **`readPageAdsEligibility` 异步回填实际生效**：等待网络静默 +7s 后，5 颗受限主页在 DOM 均已正确更新为 `投放受限`（`无广告权限: 28, 投放受限: 5, 未发布: 5`）；② **`无广告权限: 28` 的真正根因**：现代 `PROFILE_PLUS` 主页在 `/v18.0/me/accounts` 返回的 `tasks` 枚举为 **`PROFILE_PLUS_ADVERTISE`**（而非旧版 `"ADVERTISE"`），`normalizePageListRow` 仅检查 `!tasks.includes('ADVERTISE')` 导致 28 颗正常可投主页全部误判为 `无广告权限` | `extension/transports/page-session-transport.mjs:198-201`（`normalizePageListRow`）及 `extension/features/page-management.mjs:40` | 在 `normalizePageListRow` 将广告投放权限判定改为兼容现代主页前缀：`tasks.includes('ADVERTISE') || tasks.includes('PROFILE_PLUS_ADVERTISE')`，并同步 `page-management.mjs` 提示文案 |

---

## 二、Probe F 详情（`28178642815148308` 消融与零 `@defer` 备选探针）

### 1. 扩展 vs 原生请求参数 Diff 与 `getDtsgTokens` 状态
- **扩展 `getDtsgTokens({ bmId })` 实测返回**：`hasFbDtsg: true`、`hasLsd: true`、`hs` 非空、`hasRev: true`、`hasSpinR: true`、`spinB: "trunk"`、`hasSpinT: true`。
- **原生 vs 扩展表单键 Diff**：
  - 共有键：`av`、`__bid`、`__user`、`__a`、`__req`、`__hs`、`__rev`、`__comet_req`、`fb_dtsg`、`jazoest`、`lsd`、`__spin_r`、`__spin_b`、`__spin_t`、`__crn`、`fb_api_caller_class`、`fb_api_req_friendly_name`、`server_timestamps`、`variables`、`doc_id`。
  - 原生额外键：`__aaid`（`"0"`）、`dpr`（`"2"`）、`__ccg`（`"EXCELLENT"`）、`__s`、`__hsi`、`__dyn`、`__csr`、`__hsdp`、`__hblp`、`__sjsp`、`__jssesw`（`"1"`）；原生请求头额外含 `X-ASBD-ID`、`X-FB-Navigation-Chain`、`X-FB-Entry-Nonce`。

### 2. `28178642815148308` 最小变量消融实验结果（全部只读）

| 实验组 | HTTP | `chunkCount` | `nameColumn` | `roleColumn` | `actionsColumn` | `pending_business_sars` / 审批移除标记 |
| --- | --- | --- | --- | --- | --- | --- |
| `0_ext_baseline`（扩展现有基线） | `200` | `1` | **`true`** | **`true`** | **`true`** | **`true`** |
| `1_plus_headers`（加 `Accept` + `X-ASBD-ID`） | `200` | `1` | `true` | `true` | `true` | `true` |
| `2_native_hs_only`（仅换原生 `__hs`） | `200` | `1` | `true` | `true` | `true` | `true` |
| `3_native_env_no_dyn_csr`（原生环境参数，无 `__dyn`/`__csr`） | `200` | `1` | `true` | `true` | `true` | `true` |
| `4_plus_dyn_csr_with_native_hs` | `200` | `1` | `true` | `true` | `true` | `true` |
| `5_plus_dyn_csr_with_ext_hs` | `200` | `1` | `true` | `true` | `true` | `true` |

**`edge` vs `edge.node` 键位实测验证**（测试 BM 5 条边）：
- `edge` 顶层键：`["node", "userInfoForSelection", "nameColumn", "roleColumn", "statusColumn", "lastActiveColumn", "actionsColumn", "bulkUpdatePermissionsData", "cursor"]`
- `edge.node` 键：`["__typename", "id"]`
- `edge.statusColumn` 中已有 2 条成员记录直接返回 `pending_business_sars` 与 `has_admin_removal_under_integrity_review: true`。
- **结论**：无需新增任何 `__dyn`/`__csr` 指纹，扩展现有基线已返回完整内联数据，仅需修复 `normalizeBmPersonEdge` 读取 `edge.*` 及 `classifyBmRemovablePerson` 透传/策略识别。

### 3. 零 `@defer` 替代数据源备选记录（只读）
1. **Graph REST API**：
   - `GET /v18.0/{bm_id}/business_users?fields=id,name,email,first_name,last_name,role,two_fac_status,pending_email&limit=100`：`EAAI` 与 `EAAB` 均返回 HTTP `200`（`count: 5`，无 2FA 拦截），`5/5` 节点 `id` 与 `28178642815148308` 的 `BusinessUser.id` 一致。
   - `GET /v18.0/{bm_id}/pending_users?fields=id,email,role,status,owner&limit=100`：`EAAI` 与 `EAAB` 均返回 HTTP `200`（`count: 0`）。
2. **原生详情点击查询**：`BizKitSettingsPeopleDetailViewPreloadableQuery`（`doc_id: 41268644539400837`，`chunkCount: 3`，含 `email` 与 `pending_business_sars`）及 `UnifiedGlobalBusinessMigrationModalWrapperQuery`（`29517012911273089`，`chunkCount: 1`）。

---

## 三、Probe G 详情（主页投放资格回填与 `tasks` 枚举根因）

### 1. `readPageAdsEligibility` 完整执行追踪
- `AccountQualityUserPagesWrapper_UserPageQuery`（`25017863421168325`）：HTTP `200`，顶层键 `["data", "extensions"]`，`hasErrors: false`，`data.userData.id === c_user`（`true`）。
- `AccountQualityBusinessAdvertisingIssuesQuery`（`27708385888845923`）：调用次数 `0`（`userPages` 已覆盖全部 BM 主页）。
- `ContractTransportAdapter.availability('readPageAdsEligibility')` → `{ ok: true }`；`adapter.execute('readPageAdsEligibility', { bmIds: [] }, ...)` → `{ ok: true, byPageIdCount: 38, partialFailures: [] }`。
- **等待异步回填完成（静默 +7s）后 DOM 真实分布**：`投放受限: 5`、`未发布: 5`、`无广告权限: 28`（总计 `38` 行）。

### 2. `GET /v18.0/me/accounts`（38 颗主页）`tasks` 枚举统计与受限矩阵
- **去重 `tasks` 枚举集合（全部为 `PROFILE_PLUS_*` 现代枚举）**：
  `PROFILE_PLUS_MANAGE_LEADS`、`PROFILE_PLUS_MODERATE`、`PROFILE_PLUS_MESSAGING`、`PROFILE_PLUS_ANALYZE`、`PROFILE_PLUS_ADVERTISE`、`PROFILE_PLUS_CREATE_CONTENT`、`PROFILE_PLUS_FACEBOOK_ACCESS`、`PROFILE_PLUS_MANAGE`、`PROFILE_PLUS_FULL_CONTROL`、`PROFILE_PLUS_CREATIVE_MANAGEMENT`、`PROFILE_PLUS_CREATOR_MANAGEMENT`、`PROFILE_PLUS_REVENUE`
- **数量分布**：包含裸 `"ADVERTISE"`：`0` 颗；不含裸 `"ADVERTISE"`：`38` 颗；`tasks` 为空：`0` 颗；`is_published === false`：`5` 颗。
- **5 颗受限主页等待回填后 DOM 对照矩阵**：

| 主页别名 | `advertising_restriction_info` | `is_published` | `tasks_has_ADVERTISE` (`tasks_count`) | `is_permanently_closed` | 等待后 DOM 徽章 | 等待后 DOM `title` |
| --- | --- | --- | --- | --- | --- | --- |
| `PAGE_1` | `VANILLA_RESTRICTED` · `SOME_ISSUES` | `true` | `false` (`9`) | `false` | **`投放受限`** | `业务支持中心受限：VANILLA_RESTRICTED · SOME_ISSUES` |
| `PAGE_13` | `VANILLA_RESTRICTED` · `AT_RISK` | `true` | `false` (`10`) | `false` | **`投放受限`** | `业务支持中心受限：VANILLA_RESTRICTED · AT_RISK` |
| `PAGE_16` | `APPEAL_REJECTED` · `ALE` | `true` | `false` (`9`) | `false` | **`投放受限`** | `业务支持中心受限：APPEAL_REJECTED · ALE` |
| `PAGE_23` | `VANILLA_RESTRICTED` · `SOME_ISSUES` | `true` | `false` (`9`) | `false` | **`投放受限`** | `业务支持中心受限：VANILLA_RESTRICTED · SOME_ISSUES` |
| `PAGE_29` | `VANILLA_RESTRICTED` · `SOME_ISSUES` | `true` | `false` (`9`) | `false` | **`投放受限`** | `业务支持中心受限：VANILLA_RESTRICTED · SOME_ISSUES` |

---

## 四、只读合规与门禁确认

1. **100% 只读确认**：全程 0 写操作、0 mutation 提交、0 广告账户操作。
2. **清理与代码零修改确认**：临时抓包目录已永久删除；仓库代码、测试与配置保持零修改。
3. **静态门禁**：`node scripts/check.mjs --static-only` 通过（退出码 `0`，5/5 项 `PASS`，`findings: 0`）。
