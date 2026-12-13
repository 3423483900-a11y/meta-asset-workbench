# Wave 8.6 Probe H：BM 人员列表「当前登录账号自身」权威识别字段 100% 只读探针报告

> 采集时间：2026-12-03（窗口 A `127.0.0.1:9222`）  
> 脱敏声明：全文已剔除所有真实数字 ID（保留 GraphQL `doc_id`、枚举名与计数）、真实邮箱、真实姓名、真实 BM 名称、Cookie、Token、`fb_dtsg` 与 `lsd`。

---

## 一、Probe H 核心定论表

| 探测维度 | 实机结论 | 代码影响与推荐方案（`#34`） |
| --- | --- | --- |
| **`28178642815148308` 内部字段区分能力（H1）** | **不存在零额外请求即可唯一区分本人行的字段**。测试 BM 5 行在 `backed_user_type`、`can_viewer_edit_user_info_result`、`can_viewer_manage_business_account_permissions_result` 上取值完全一致；`data.node` 无个人 `{uid}` 或自身 `BusinessUser.id`；且 BM 成员姓名与个人主页 `me.name` 不一致（`anyRowMatchesMeName: false`），`deriveBmContext` 无 `accountEmail`（`hasAccountEmail: false`） | 仅靠 `28178642815148308` + `deriveBmContext` 无法可靠识别本人行 |
| **Graph REST 权威自身映射（H2）** | **`GET /v18.0/me/business_users?fields=id,business{id},email,name&limit=100`**（`EAAI` / `EAAB` 均 HTTP `200`，返回全量 `16` 个 BM 映射）**直接返回当前操作员在每个 BM 下的 `BusinessUser.id`**，与 `28178642815148308` 本人行 `node.id` **100% 精确匹配**（`matchesSelfBusinessUserId: true`）；`EAAI` 下 `GET /v18.0/me?fields=id,name,email`（`hasEmail: true`、`matchesSelfRowEmail: true`）可辅助互证 | 新增只读契约 `readSelfBusinessUsers`（`GET /v18.0/me/business_users`），按 `${accountId}:${revision}` 做纯内存短时缓存并在 `listBmPeopleAndInvites` 时并行拉取注入 `selfBusinessUserId` / `selfBusinessUserEmail` / `selfBusinessUserName` |

---

## 二、H1：`session.context` 与测试 BM 5 行布尔/枚举特征对照表

### 1. 运行态 `deriveBmContext` 摘要
- `hasAccountId`: `true`、`hasAccountName`: `true`、`hasAccountEmail`: `false`
- `deriveBmContextKeys`: `["mode", "accountId", "accountName", "businesses", "bmId", "bmName", "role"]`
- `anyRowMatchesMeName`: `false`（`matchedNameRowIdx: -1`）
- `dataNodeTopKeys`: `["__typename", "business_users_and_invitations", "if_viewer_can_bulk_update_user_business_permissions", "id", "__module_operation_BizKitSettingsPeopleTableList_business_bulkAssignAssetsStatus", "__module_component_BizKitSettingsPeopleTableList_business_bulkAssignAssetsStatus"]`

### 2. 测试 BM 5 行布尔/枚举特征对照表（已脱敏）

| 行索引 | 本人行 | `matchesMeName` | `matchesMeEmail` | `nodeIdEqualsUid` | `backed_user_type` | `can_viewer_edit_user_info_result` | `can_viewer_manage_business_account_permissions_result` | `can_viewer_remove_result`（`did_pass_policy` / `reason_chain`） | `has_admin_removal_under_integrity_review` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **`idx: 0`** | **`true`** | `false` | **`true`** | `false` | `"FACEBOOK"` | `null` / `AllowIfViewerWithPeopleManageCanManageNonFullControlUserRule` | `true` / `AllowIfViewerCanPassUnifiedPermissionCheckerRule` | `false` / `DenyIfUserRemovalUnderIntegrityReviewRule` | `true` |
| `idx: 1` | `false` | `false` | `false` | `false` | `"FACEBOOK"` | 同上 | 同上 | `true` / `AllowIfViewerWithPeopleManageCanManageNonFullControlUserRule` | `false` |
| `idx: 2` | `false` | `false` | `false` | `false` | `"FACEBOOK"` | 同上 | 同上 | `true` / `AllowIfViewerWithPeopleManageCanManageNonFullControlUserRule` | `false` |
| `idx: 3` | `false` | `false` | `false` | `false` | `"FACEBOOK"` | 同上 | 同上 | `false` / `DenyIfUserRemovalUnderIntegrityReviewRule` | `true` |
| `idx: 4` | `false` | `false` | `false` | `false` | `"FACEBOOK"` | 同上 | 同上 | `true` / `AllowIfViewerWithPeopleManageCanManageNonFullControlUserRule` | `false` |

---

## 三、H2：3 条 Graph REST 只读探测摘要（`https://adsmanager-graph.facebook.com/v18.0/`）

| 接口 | 令牌 | HTTP 状态 | 错误 | 关键布尔验证结果 |
| --- | --- | --- | --- | --- |
| `GET /v18.0/me?fields=id,name,email` | `EAAI` | `200` | `null` | `idEqualsUid: true`、`hasName: true`、**`hasEmail: true`**、**`matchesSelfRowEmail: true`** |
| `GET /v18.0/me?fields=id,name,email` | `EAAB` | `200` | `null` | `idEqualsUid: true`、`hasName: true`、`hasEmail: false`、`matchesSelfRowEmail: false` |
| `GET /v18.0/me/business_users?fields=id,business{id},email,name&limit=100` | `EAAI` | `200` | `null` | `count: 16`、**`matchesSelfBusinessUserId: true`** |
| `GET /v18.0/me/business_users?fields=id,business{id},email,name&limit=100` | `EAAB` | `200` | `null` | `count: 16`、**`matchesSelfBusinessUserId: true`** |
| `GET /v18.0/{bm_id}/business_users?fields=id,name,email,first_name,last_name,role,user&limit=100` | `EAAI` / `EAAB` | `200` | `null` | `count: 5`、`exposesUserObject: false`、`anyUserIdEqualsUid: false` |

---

## 四、只读合规与门禁确认

- **100% 只读确认**：全程 0 写操作、0 mutation、0 广告账户操作。
- **清理与零修改确认**：临时抓包目录已永久删除；仓库代码、配置与测试保持零修改。
- **静态门禁**：`node scripts/check.mjs --static-only` 通过（退出码 `0`，5/5 项 `PASS`，`findings: 0`）。
