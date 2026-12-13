# BM 人员与邀请列表契约 · 单目标只读实测（脱敏）

- 抓包时间：2026-12-01
- 目标操作：`listBmPeopleAndInvites`
- 页面：`https://business.facebook.com/latest/settings/business_users?business_id={bm_id}`
- 测试 BM：`{bm_id}`（唯一授权测试 BM）；操作员：`{uid}`（会话内与 `c_user` 一致，未出现重登录/身份不符）
- 方式：新建前台标签页 → CDP `Network.enable` → 单次 `Page.navigate` → 观察窗口内只读记录，未点击、未写、未翻页
- 脱敏：`{bm_id}` / `{uid}` / `{page_id}` / `{email}` / `{asset_id}` / `@token@` 为占位；`doc_id` 与 `task_id` 为平台常量，按仓库既有约定保留原值

---

## 1. 结论摘要（先看这个）

| 结论 | 判定 |
|---|---|
| 目标操作 `listBmPeopleAndInvites` 是否出现在现网请求 | **未出现**：观察窗口内 0 条同名请求，页面 HTML 内 0 次字符串命中 |
| 历史 `BizKitSettingsPeopleTableListPaginationQuery`（doc `26929347616691112`） | **RETIRED**：0 条请求命中，页面 HTML 内 0 次命中；无替代 `doc_id` 被观测到 |
| 首屏人员/邀请表数据从哪来 | **服务端 SSR 预加载**（Relay preload，随文档一起下发），首屏不触发客户端列表请求 |
| 客户端当前使用的操作形态 | Relay **module operation** 命名：`BizKitSettingsPeopleTableList_business_bulkAssignAssetsStatus`（页面内以 `__module_operation_…` 前缀出现），**未观测到 `doc_id`** |
| 是否存在可触发的分页请求 | **否**：`page_info.has_next_page = false`，单页返回，无下一页游标可核对 |
| `owned_ad_accounts` / `client_ad_accounts` | **CONFIRMED_ABSENT_IN_CAPTURE**：页面载荷 0 次命中 |

> 工程含义：这条列表走的是「文档级 SSR + module operation」，不是「客户端 `POST /api/graphql/` + `doc_id`」。
> 若 V2 要接这张表，要么按 module operation 走，要么直接消费文档内的 preload 结构；沿用历史 `doc_id` 的做法已失效。

---

## 2. 观察窗口内实际发出的 GraphQL 请求（全部只读）

端点统一为 `POST https://business.facebook.com/api/graphql/`，鉴权为 Cookie 会话 + 体内一次性令牌（无 Bearer）。

| friendlyName | doc_id | 作用 |
|---|---|---|
| `BizKitSettingsPeopleMixedPermissionsNoticeQuery` | `29625424000376073` | 人员页横幅/实验位（本页唯一与「人员」直接相关的客户端查询） |
| `useFetchAdAccountsForL4ContextQuery` | `28825106210486219` | 广告账户上下文 |
| `useFetchAdAccountsNameByIdQuery` | `27797550453214383` | 广告账户名称 |
| `AdsAccountSwitcherQuerySideSheetQuery` | `27228435693490925` | 账户切换侧栏 |
| `AdsAccountSwitcherProfileButtonContainerQuery` | `24161142103561749` | 右上账号区 |
| `AdsAccountSwitcherProfileButtonContainerModalQuery` | `25006178235715026` | 账号区弹层 |
| `BizKitAccountSwitcherWelcomeTourQuery` | `24642513438763870` | 引导 |
| `BizKitHelpTraySideBarNotificationWrapperQuery` | `27702410199359823` | 帮助托盘 |
| `UnifiedGlobalBusinessMigrationModalWrapperQuery` | `29517012911273089` | 迁移弹窗 |
| `PageContentTabUpdateBizKitWaitlistStatusMutation` | `23980291878229406` | 等待名单状态（页面自发的埋点式 mutation） |
| `useUserSessionDataMutation` | `24417057497954600` | 会话数据 |
| `JustKnobsAsyncGetBoolWithoutHashvalQuery` | `8902413049861666` | 开关 |
| `NorthStarBusinessUnifiedScopingSelector*Query` | `28183223691347905` / `37857269907251700` / `30477489891850807` / `24391993420460634` | 业务范围选择器 |
| `MAIBAMBSOrdinaryUnreadExposureObserverQuery` | `29332248773126962` | 未读曝光观测 |

要点：**没有任何一条**承载人员/邀请列表数据；人员表数据在文档里。

---

## 3. 首屏数据来源与响应结构（SSR preload）

数据在文档 HTML 的 Relay preload 中，取值路径：

```
result.data.business.business_users_and_invitations.edges[].node
result.data.business.business_users_and_invitations.page_info.{has_next_page, end_cursor}
result.extensions.{is_final, sequence_number, phd2_indexes}
```

- `edges[]`：本页 8 行（含「你」、普通成员、以及 `BusinessRoleRequest` 邀请项）
- `page_info.has_next_page`：**`false`**（实测取值）
- `page_info.end_cursor`：键存在，取值本次未读取 → 游标内容 `CONFIRMED_ABSENT_IN_CAPTURE`
- 每个 `node` 自带 `cursor` 字段（行级游标，与 list 级 `end_cursor` 分离）

---

## 4. 行节点字段矩阵（按页面列分组）

`__typename` 观测到的取值：`BusinessUser`、`BusinessRoleRequest`。

| 分组 | 字段 |
|---|---|
| 身份 | `id`、`businessUserID`、`businessUserName`、`name`、`firstName`、`lastName`、`userInfoForSelection` |
| 名字列 `nameColumn` | `invited_email`、`invited_name`、`invitee`、`invite_origin`、`is_invited_user_type_mwa`、`pendingEmail`、`pending_email`、`is_mma`、`external_enterprise_name` |
| 权限列 `roleColumn` | `should_use_spark_permissions`、`permitted_business_account_tasks[].task_id`、`permitted_business_account_tasks_summary`、`standalone`、`advanced_access_details`、`advanced_access_summary`、`primary_access_details`、`primary_access_summary`、`role_request_status`（观测值 `PENDING`） |
| 状态列 `statusColumn` | `last_active_time`、`pending_business_sars`、`has_permission_change_under_integrity_review`、`has_admin_removal_under_integrity_review`、`sso_migration_status`、`expiry_time`、`can_viewer_remove_result`、`is_last_mv4b_key_admin`、`backed_user_type`、`did_pass_policy`、`backed_instagram_account_username` |
| 操作列 `actionsColumn` | `if_viewer_can_assign_assets_to_user`、`can_viewer_assign_assets_to_user_result`、`is_invitation_resendable`、`is_invitation_cancellable`、`can_viewer_manage_invite_result`、`email`、`link`、`ownerBusiness`、`bulkUpdatePermissionsData`、`cursor` |
| 查看者 | `if_viewer_can_edit_user_info`、`can_viewer_edit_user_info_result`、`reason_chain` |

`permitted_business_account_tasks[].task_id` 本次观测到的取值（业务资产级，与 `docs/agents/live-capture-playbook.md` 里 PAGE 级 task 目录不同一套）：`926381894526285`、`388517145453246`、`245181923290198`。

> 差异提醒：`bm-add-page/contracts.md` §7.4 记的是**主页资产**的 `PROFILE_PLUS_*` task；本表是**业务资产组合访问权限**，两套 task_id 不可混用。

---

## 5. `CONFIRMED_ABSENT_IN_CAPTURE` 清单

以下字段/结构在本次实测中**不存在**，不得在代码或配置里假设其存在：

1. `owned_ad_accounts`（0 次命中）
2. `client_ad_accounts`（0 次命中）
3. 平铺的 `role` 字段（只有 `roleColumn` / `role_request_status` / `permitted_business_account_tasks_summary`）
4. 平铺的 `page_info`（只在 `business_users_and_invitations` 层级，不在 node 内）
5. `edge` 层级的 `email` 以外的账号 ID 字段（node 只给 `id` / `businessUserID`，无广告账号列表）
6. `listBmPeopleAndInvites` 这个 friendlyName（0 请求、0 命中）
7. 该列表的客户端 `variables` 结构（无客户端请求，无从观测）
8. `page_info.end_cursor` 的取值

---

## 6. 边界与异常（重要，直接影响后续抓包脚本）

1. **未触发任何闸门**：无 2FA、无 `/checkpoint`、无 CAPTCHA、无 `2136001`、无 HTTP 429 / code 613、无权限报错；登录态有效，`c_user` 与请求体内 `av` / `__user` 一致。
2. **隐藏标签页不产数据请求**：新开的 `about:blank` 标签若不模拟焦点，Comet 会把路由数据请求挂起（实测前 3 轮 0 条人员相关请求、页面空白）。必须 `Emulation.setFocusEmulationEnabled(true)` + `Page.setWebLifecycleState('active')`，页面才渲染人员表并给出真实 `visibilityState=visible / hasFocus=true`。
3. **`Page.navigate` 的文档请求不落 `Network` 的 XHR/Fetch/Document 记录**：本次文档级 SSR 数据只能从 `document.documentElement.outerHTML` 里取值，不能靠抓 document 请求体。
4. **.NET `ClientWebSocket` 一旦取消待决 `ReceiveAsync` 就会断连**：观察窗口必须用「剩余时长」做单次长阻塞，不能用短超时轮询；需要收尾探测时另开一条 WebSocket。
5. **PowerShell `-match` 默认大小写不敏感**：脱敏正则必须用 `-cmatch`，否则任意字母数字串（含 BM 名称）会被误判为枚举而原样泄漏。
6. **CSS 属性选择器值不能裸写 `/login`**：`form[action*=/login]` 会让整条选择器抛 `SyntaxError`，导致 `Runtime.evaluate` 返回 `Uncaught` 且探测结果全空。

---

## 7. 抓包纪律执行情况

- [x] 单次 `Page.navigate`、单目标、单测试 BM；未批量遍历、未翻页（`has_next_page=false`，无页可翻）
- [x] 零写操作：未邀请、未删除、未修改权限；未触碰任何其他 BM / 生产资产
- [x] 零凭证外泄：未记录 Cookie、`fb_dtsg`、`lsd`、`c_user`、`xs`、密码；请求头未落盘
- [x] 零原始产物：**未生成任何 `.har` 或 CDP 转储文件**，全程只在进程内存与 stdout 中做结构化摘要
- [x] 全文脱敏：真实 BM / 账号 / 邮箱 / 资产 ID 均已占位；`doc_id` 与 `task_id` 为平台常量

**最终确认：原始 HAR 已删除（本轮从未落盘任何 HAR / 转储文件），本文件零真实数字 ID、零邮箱、零凭证。**
