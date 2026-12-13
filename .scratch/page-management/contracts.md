# 公共主页访问权限（`tab=profile_access`）现网契约

> 单目标只读最小现网抓包（1 次导航 + 1 次用于记录该导航请求的 reload），仅测试账号与唯一授权测试主页。
> 全流程 100% 脱敏：账号 / 主页 / BM / 邀请 / 姓名 / 邮箱均为占位符，无任何真实数字 ID 或凭证。

---

## 1. 结论

| 项目 | 结论 |
| --- | --- |
| `CometProfilePlusAdminPermissionsRootQuery` | **文档级 SSR preload**，不是客户端 GraphQL 请求 |
| 历史 `doc_id` `7549643858456643` | **RETIRED**（HTML 与 preload 载荷中 0 次命中，现网抓包无任何请求携带该 doc_id） |
| 现网 `friendlyName`（线上请求形态） | `CONFIRMED_ABSENT_IN_CAPTURE`（本次窗口内无对应客户端请求） |
| 现网 `doc_id` | `CONFIRMED_ABSENT_IN_CAPTURE` |
| 请求 `variables` 结构 | `CONFIRMED_ABSENT_IN_CAPTURE`（无请求即无 variables） |
| 首屏权限名册来源 | `result.data.viewer.actor` 内嵌 Relay 预取缓存（`__bbox`） |

即：该页首屏名册在文档 HTML 中一次给全，客户端不再发同名查询；任何 V2 接入只能消费预载结构，不能复用历史 `doc_id`。

---

## 2. 通道与传输形态

```json
{
  "operation": "CometProfilePlusAdminPermissionsRootQuery",
  "channel": "browser-session",
  "strategy": "document-ssr-preload",
  "transport": "HTML <script> RelayPrefetchedStreamCache",
  "endpointPath": "CONFIRMED_ABSENT_IN_CAPTURE",
  "httpMethod": "CONFIRMED_ABSENT_IN_CAPTURE",
  "docId": "CONFIRMED_ABSENT_IN_CAPTURE",
  "preloadRoot": "require[].__bbox.require[].__bbox.result",
  "extensions": { "is_final": true, "sequence_number": "number" }
}
```

载荷定位（结构路径，非值）：

```
$.require[].__bbox.require[].__bbox.result.data.viewer.actor
```

- `result.data.nux = null`；`viewer` 只含 `actor` 一个键（`viewer.actor`）。
- 该 `<script>` 内出现且仅出现一个 `*Query` 名称 token：`CometProfilePlusAdminPermissionsRootQuery`；无 `__module_operation_*` / `__module_component_*` token。

---

## 3. 身份参数

| 参数 | 形态 | 说明 |
| --- | --- | --- |
| `av` | `str:numeric(len=15)` | 纯数字字符串，非对象、非 token |
| `__user` | `str:numeric(len=15)` | 同上，与 `av` 同型 |
| 鉴权 | Cookie 会话 + 请求体内一次性 token | 无 `Bearer`；本摘要不记录任何 Cookie / token |

`av` 与 `__user` 为**定长 15 位数字字符串**，两者同型同长；与登录态一致，未出现重登。

---

## 4. 数据根与四段结构

数据根：`result.data.viewer.actor`（`actor` = 当前访问的主页，同时携带公开 ID 与内部 ID 双轨）：

| 字段 | 形态 | 语义 |
| --- | --- | --- |
| `id` | `str` | 对象 ID |
| `profile_business_id` | `str` | 主页公开 ID（`{page_profile_id}`） |
| `delegate_page.pageID` | `str` | 主页内部 ID（`{page_internal_id}`） |
| `delegate_page.pageName` | `str` | 主页名（`{page_name}`） |
| `name` | `str` | 展示名 |
| `if_viewer_can_manage_permissions` | `obj:id` | 当前 viewer 的权限判定位 |
| `user_category_with_admins_or_limited_access_roles` | `str` | 当前 viewer 在该主页的管理员类别 |

### 4.1 个人管理员 / 直接管理员段

两条并列来源：

1. `result.data.viewer.actor.core_app_direct_admins_and_invites`
   - `edges[]`（本次 3 条）→ `node` + `cursor`
   - `page_info { end_cursor: str, has_next_page: false }`
2. `result.data.viewer.actor.core_app_admins_for_additional_profile`
   - `edges[]`（本次 3 条）→ 仅 `node`，**无 `cursor`、无 `page_info`**

另有分组视图：

| 路径 | 形态 |
| --- | --- |
| `viewer.actor.full_control_users` | `edges: arr[0]` + `page_info{end_cursor:null, has_next_page:false}` |
| `viewer.actor.partial_access_users` | `edges: arr[0]` + `page_info{end_cursor:null, has_next_page:false}` |

### 4.2 待处理邀请段

| 路径 | 形态 | 备注 |
| --- | --- | --- |
| `viewer.actor.outgoing_core_app_admin_invites` | `arr[0]` | 空数组，是“发出中的管理员邀请”容器 |
| `viewer.actor.outgoing_limited_access_role_admin_invites` | `arr[0]` | 空数组 |
| `viewer.actor.perms_for_limited_access_roles` | `arr[0]` | 空数组 |
| `viewer.actor.pending_admin_change` | `null` | 无待生效变更 |
| `viewer.actor.profile_admin_invite_id` | `CONFIRMED_ABSENT_IN_CAPTURE` | HTML 与载荷均 0 次命中，**该字段名在本页现网载荷中不存在** |
| `viewer.actor.pending_invites` | `CONFIRMED_ABSENT_IN_CAPTURE` | 同上 |

### 4.3 合作 BM 段（agency / 合作方业务主体）

| 路径 | 形态 |
| --- | --- |
| `viewer.actor.delegate_page.agency_businesses_with_permitted_tasks[]` | `{ business: { id, name, profile_picture_url }, permitted_task_names: arr[] }` |
| `viewer.actor.delegate_page.pending_agency_business_requests` | `{ count: num, edges: arr[0], page_info { end_cursor: null, has_next_page: false } }` |
| `viewer.actor.delegate_page.if_viewer_can_invite_business_user_and_assign_to_page` | `null` |
| `viewer.actor.delegate_page.if_viewer_can_request_business_user_and_assign_to_page` | `null` |
| `viewer.actor.delegate_page.if_viewer_can_see_business_users_in_comet_page_access` | `null` |
| `viewer.actor.profile_with_biz_tools_agency_list[]` | `{ id }` |

### 4.4 归属 BM 段

| 路径 | 形态 | 备注 |
| --- | --- | --- |
| `viewer.actor.additional_profile_owning_business` | `null` | 键存在、值为 null |
| `viewer.actor.delegate_page.owner_business` | `null` | 键存在、值为 null |
| `viewer.actor.delegate_page.business_presence_node` | `null` | 键存在、值为 null |
| `viewer.actor.delegate_page.inferred_parent_page` | `null` | 键存在、值为 null |

即：本测试主页**没有**归属 BM 侧数据返回（`owned_ad_accounts` / `client_ad_accounts` 类字段在本页载荷中同样 `CONFIRMED_ABSENT_IN_CAPTURE`）。

---

## 5. 节点字段矩阵

`core_app_direct_admins_and_invites.edges[].node`：

| 字段 | 形态 |
| --- | --- |
| `__typename` | `str`（本次观测 `AdditionalProfileCoreAppAdminInfo`） |
| `__isProfilePlusAdminInfo` | `str`（内联联合判别位） |
| `admin_or_invitee_id` | `str` |
| `admin_profile` | `obj` |
| `admin_type` | `str` |
| `is_visible_admin` | `bool` |
| `permissions` | `arr[7]` |
| `target_profile` | `obj` |
| `is_current_viewer` | `bool` |
| `is_pending_removal` | `bool` |
| `admin_row_meta_text` | `null` |
| `can_modify_access_level` | `bool` |
| `can_viewer_remove_admin` | `bool` |
| `is_mma_admin_user` | `bool` |

`core_app_admins_for_additional_profile.edges[].node`：同上但无 `admin_or_invitee_id`，改带 `user: obj`（`__typename` 观测 `User`）。

`delegate_page.available_permission_tasks_ui_configs[]`（权限任务目录，本次 8 条）：

| 字段 | 形态 |
| --- | --- |
| `task_id` | `str:numeric`（值不落地） |
| `task_label` | `str` |
| `task_permission_type` | `str` |
| `hard_implied_task_ids` | `arr[]` |
| `implied_task_ids` | `arr[]` |

---

## 6. 分页结构

| 集合 | `page_info` | `has_next_page` | `end_cursor` |
| --- | --- | --- | --- |
| `core_app_direct_admins_and_invites` | 有 | `false` | `str` |
| `full_control_users` | 有 | `false` | `null` |
| `partial_access_users` | 有 | `false` | `null` |
| `delegate_page.pending_agency_business_requests` | 有 | `false` | `null` |
| `core_app_admins_for_additional_profile` | **无** | — | — |

四处分页全部 `has_next_page=false`，因此**不存在可触发的下一页请求**；游标结构仅观测到键形态，未发起翻页。
节点级游标：`core_app_direct_admins_and_invites.edges[].cursor`（`str`）存在。

---

## 7. 缺失项（`CONFIRMED_ABSENT_IN_CAPTURE`）

- `profile_admin_invite_id`（HTML 与 preload 载荷均 0 命中）
- `pending_invites`、`page_admins`、`admins`（作为独立键）、`personal_admins`、`partner_business`、`container` / `container_id`、`owned_by` / `owner`（作为独立键）、`invite_id`、`invited_email`、`invited_name`、`role` / `role_id`、`admin_permissions`、`admin_status`
- 客户端 `variables` 结构、线上 `doc_id`、线上 `friendlyName`、`endpointPath`
- `owned_ad_accounts` / `client_ad_accounts`（本页不返回广告账户列表）
- 归属 BM 实体（三处键值均为 `null`）

---

## 8. 同窗口内观测到的客户端请求（用于证明“不是客户端查询”）

本次 reload 窗口共捕获 12 条 `POST` GraphQL，全部为该页外壳的旁路查询，**无一条**是 `CometProfilePlusAdminPermissionsRootQuery`：

`MAWVerifyThreadCutover_ContactCapabilities2Query` · `RTWebCallBlockSettingHooksQuery` · `useGroupsCometTabBadgeCountQuery` · `AppLastUsedTimestampsFetcherQuery` · `usePseudoBlockedUserInterstitialF3Query` · `CometNotificationsDropdownQuery` · `FBYRPTimeLimitsEnforcementQuery` · `FBScreenTimeLogger_syncMutation` · `useCometAdditionalProfilePlusConfigQuery` · `useCometWatchBadgeCountQuery` · `CometGamingBadgeCountQuery` · `fetchMWChatVideoAutoplaySettingQuery`

（以上均 `status=200`，`av`/`__user` 同型；不记录各自 `doc_id`，避免把外壳查询的 `doc_id` 误当本页契约。）

---

## 9. 关键边界 / 异常

1. **本操作没有线上请求**：`CometProfilePlusAdminPermissionsRootQuery` 只作为 SSR 预载的根查询名出现在文档 `<script>` 中，线上 0 条同名请求 → 历史 `doc_id` `7549643858456643` 判定 `RETIRED`，且无“新 doc_id”可记录（走 SSR preload）。
2. **双 ID 轨道**：同一主页同时给 `profile_business_id`（公开 ID）与 `delegate_page.pageID`（内部 ID），V2 落库必须分列存放，严禁互相覆盖。
3. **两条管理员集合语义不同**：`core_app_direct_admins_and_invites` 带节点游标与 `admin_or_invitee_id`；`core_app_admins_for_additional_profile` 无游标、改带 `user` 对象。二合一时需按 `admin_or_invitee_id` / `user.id` 去重，不能按数组下标对齐。
4. **“待处理邀请”是空容器而非缺失字段**：`outgoing_core_app_admin_invites` 等三个容器存在且为 `arr[0]`；`profile_admin_invite_id` 才是真正不存在的字段名（`CONFIRMED_ABSENT_IN_CAPTURE`），不得用作邀请主键。
5. **单页闭环**：四处 `page_info.has_next_page=false`，本次**无法**触发分页游标请求（第 04 条允许的“单次游标核对”无触发条件）。
6. **隐藏/后台标签页拿不到数据**：新开标签若不模拟前台焦点，Comet 会推迟路由数据；必须 `Emulation.setFocusEmulationEnabled(true)` + `Page.setWebLifecycleState('active')` 才能拿到首屏名册。
7. **文档级 SSR 抓不到网络体**：`Page.navigate` 的文档请求不进 `Network` 记录，预载数据只能从 `document.documentElement.outerHTML` 的 `<script>` 读取。
8. **工具陷阱**：页面内做大规模 JSON 遍历易把渲染进程拖死（本次两次超时后改为“取单个 `<script>` 文本、本地解析”，稳定且快）；PowerShell `ConvertFrom-Json` 遇到重复键（如 CLDR 的 `g:i A` / `g:i a`）会直接失败，故只对含数据的单条 `<script>` 解析。
9. **闸门全部未触发**：无 2FA、无 `/checkpoint`、无 CAPTCHA、无 `2136001`、无 429 / code 613；登录态未失效。
10. **只读边界守住**：零新增管理员、零移除、零取消邀请、零密码输入；未触碰其他主页或 BM，未进入任何主页管理员编辑入口。

---

## 10. 纪律核对

- [x] 脱敏摘要已提取（本文）
- [x] 无 Cookie / `EAAB`·`EAAG`·`EAAI` / `Page access_token` / `fb_dtsg` / `lsd` / 密码
- [x] 无真实数字 ID、邮箱、姓名（全部占位符）
- [x] 原始 HAR / CDP 转储未落盘：全程内存提取，仅一条 `<script>` 文本落地到系统临时目录并立即删除
- [x] 抓包辅助脚本已删除，`.scratch/page-management/` 仅保留本文件
