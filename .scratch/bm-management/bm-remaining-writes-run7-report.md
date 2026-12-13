# BM 剩余写契约 · 第 7 次运行报告（只读勘察 + 三项硬阻断）

- 运行时间：2026-12-02 16:20–16:40（Asia/Shanghai）
- 任务：单会话最小抓包，覆盖 `readBmInvitation` + `acceptBmInvitation`（子任务 A）、`removeBmMember`（子任务 B）、`removeBmAdAccount`（子任务 C）
- 页面：`https://business.facebook.com/latest/settings/business_users?business_id={bm_id}`、`.../ad_accounts?business_id={bm_id}`
- 装置：Chrome 158 CDP `127.0.0.1:9222`（唯一 profile `chrome-cap-20261202-111423`），自带 Node 24 直连 page WebSocket，`Runtime.evaluate` + `Input.dispatchMouseEvent` + `Page.captureScreenshot`
- 脱敏：账号 `{uid_a}` / `{uid_b}`，BM `{bm_id}`，邀请令牌 `@invite_token@`，成员 `{member_id}`、`{member_name}`，广告账户 `{ad_account_id}`，邮箱 `{email}`；`doc_id` / `task_id` / 枚举原样保留
- 结论级别：**本轮为纯只读勘察，写入 0 次，目标请求捕获 0 条**（三项任务在提交前被硬性阻断）

---

## 1. 一句话状态

三个子任务**全部无法进入写路径**：A 缺 `{uid_b}` 会话与邀请令牌，B 依赖 A 且 B 尚不是成员，C 的目标资产在该 BM 内根本不存在（广告账户总数为 0）。因此本轮没有产出任何 mutation 契约，只产出可直接复用的只读事实与阻断证据。

---

## 2. 执行时间线（全部只读）

| 步骤 | 动作 | 结果 |
| --- | --- | --- |
| 1 | 枚举 CDP 目标 | 4 个 page：`profile.php` + `business_users` + 2 个 `business_info`；无新建页签 |
| 2 | 读 `CurrentBusinessUser` | 单账号 `{uid_a}`，`business_role=ADMIN`，`personal_user_id` 与 `c_user` 同源 |
| 3 | `Emulation.setFocusEmulationEnabled` + `Page.setWebLifecycleState('active')` | 页面从 `hidden` 转 `visible`，人员表正常渲染（沿用 §6.2 的隐藏页签坑） |
| 4 | 深走 relay preload（`script[type="application/json"]`，13k+ 节点） | 命中 `business_users_and_invitations`，`edges`=4，`has_next_page=false` |
| 5 | 抽取行级 fragment（`__typename` 分型） | `BusinessRoleRequest`×1 + `BusinessUser`×3 |
| 6 | 切 `ad_accounts?business_id={bm_id}`（同一页签，未新建） | 空态「未添加任何广告账户」，`owned_ad_account` / `client_ad_account` 命中 0 |
| 7 | 回切 `business_users` | 前台页签恢复，`vis=visible`、`focus=true` |

未触发：2FA、`/checkpoint`、CAPTCHA、`2136001`、HTTP 429、`code 613`、权限报错。登录态全程有效。

---

## 3. 只读事实（可直接复用）

### 3.1 待处理邀请行（`BusinessRoleRequest`）

| 字段 | 观测值 |
| --- | --- |
| `id` | 16 位纯数字（BM 域内请求节点） |
| `invited_email` / `email` | 存在，`{email}` |
| `invite_origin` | `MBS_INVITE_USER_FLOW` |
| `role_request_status` | **`PENDING_INTEGRITY_REVIEW`** |
| `is_invitation_cancellable` | `true` |
| `is_invitation_resendable` | `true` |
| `link` | **`null`** ← 直接导致拿不到 `{invite_url}` |
| `invitee` | `null` |
| `is_invited_user_type_mwa` | `true`（Meta 工作账号型邀请） |
| `ownerBusiness` | 对象存在 |

### 3.2 成员行（`BusinessUser`）—— 回答子任务 B 的 ②「入参 ID 语义」

| 字段 | 观测值 |
| --- | --- |
| `id` | 14 位纯数字 |
| `businessUserID` | 14 位纯数字，**与 `id` 同值** |
| `backed_user_type` | `FACEBOOK` |
| `email` | 空字符串 |
| `pendingEmail` | 有值，`{email}` |
| `expiry_time` | `0` |
| `is_last_mv4b_key_admin` | `false` |
| `can_viewer_remove_result` | 对象存在（移除入口对当前 viewer 开放） |
| `can_viewer_manage_business_account_permissions_result` | 对象存在 |

> 结论雏形：列表侧同时给出 `id` 与 `businessUserID` 且两者同值，都是 **BM 域内数字**（非 FB 全局 uid、非 `act_` 前缀、非 graph 节点 `t_` 形式）。写端点到底吃哪一个，仍需真实 mutation 体才能定论 —— 本轮未取得。

### 3.3 广告账户页（子任务 C 的目标）

| 证据 | 观测 |
| --- | --- |
| 空态文案 | 「未添加任何广告账户」+「把广告账户添加到这个业务资产组合，以便集中管理所有业务资产。」 |
| 载荷命中 | `owned_ad_account` = 0、`client_ad_account` = 0、`permitted_tasks` = 0 |
| 子页签 | 无「自有」/「共享」分区（`自有` 命中 0，`共享`/`客户` 均为导航杂词） |
| `__typename=AdAccount` 数据节点 | 0（43 次 `AdAccount` 全在 JS 模块定义里，不是数据） |

> 结论：该 BM 的自有广告账户 = 0，共享（client）广告账户 = 0。`{test_client_ad_account_id}` 在此 BM 不存在，`removeBmAdAccount` 无对象可移除。

### 3.4 需求 ① 的先行结论（`CONFIRMED_ABSENT_IN_CAPTURE`）

在**人员设置页**的只读载荷中，以下键全部 0 命中，不得在代码里假设存在：

1. `invited_user_id`
2. `invite_join_id`
3. `join_id`
4. `chosen_account_type`
5. `biz_login_source`
6. `status`（只有 `role_request_status`，且取值是 `PENDING_INTEGRITY_REVIEW`）

> 注意边界：这是**设置页人员表侧**的载荷，不是邀请落地页（`{invite_url}` 打开后的那个页面）。落地页载荷本轮完全未接触，因此 4 个透传参数如何进入接受请求体（需求 ②）与接受端点是 `b-graph` 还是 `business.facebook.com/api/graphql/`（需求 ③）**仍为未测**。

---

## 4. 三个子任务的阻断分析

### 4.1 子任务 A —— 双阻断

| 阻断 | 事实 |
| --- | --- |
| 会话 | 本机只有 1 个调试 profile、1 个已登录账号 `{uid_a}`；`{uid_b}` 不存在于任何 CDP 目标。切号需人工完成（约束 04 禁止代填/自动切号） |
| 令牌 | 待处理邀请 `link = null`，`{invite_url}` 只存在于 `{uid_b}` 收件箱；页面侧无「复制邀请链接」可取值 |
| 附加风险 | `role_request_status = PENDING_INTEGRITY_REVIEW`，与 §11.3 记录的第三种回执态一致；即使拿到 token，接受端也可能直接拒绝 |

### 4.2 子任务 B —— 依赖 A

3 名成员中不含 `{uid_b}`（B 仍是 pending 邀请，不是 `BusinessUser`）。A 不落地则 B 无移除对象。移除入口本身对当前 viewer 开放（`can_viewer_remove_result` 有值），一旦 A 成功即可直接跑。

### 4.3 子任务 C —— 资产不存在

见 §3.3。不是权限问题、不是风控问题，是**对象不存在**。两种收敛方式：

1. 先把一个 client 广告账户共享进 `{bm_id}`，再做 1 次移除（多出 1 次写，需另行授权）；
2. 本轮只交 A、B 两节契约，C 标 `ASSET_ABSENT` 关闭。

---

## 5. 需要操作员决定的三件事

1. **切号**：在该 Chrome 窗口退出 `{uid_a}`、登录 `{uid_b}`，回一句「B 已登录」。
2. **给 `{invite_url}`**：B 收件箱里那条邀请链接（落盘时 100% 替换为 `@invite_token@`）。或授权点一次「重新发送邀请」——那是 1 次写操作，需显式点头。
3. **确认 C 的目标**：`{test_client_ad_account_id}` 是否根本不在 `{bm_id}`（已移除 / 从未共享 / 属于别的 BM）。若属别的 BM，超出本次白名单，需另行授权。

---

## 6. 现场与纪律核对

- [x] 写入次数 **0**；无 mutation 提交，无 `Fetch.failRequest` 拦截（根本没走到提交）
- [x] 单目标、单 BM、单会话；未批量遍历、未翻页（`has_next_page=false`，无页可翻）
- [x] 未新建任何页签（`ad_accounts` 是同一页签内跳转，已回切）
- [x] 零凭证外泄：未记录 Cookie、会话令牌、一次性表单令牌（`fb_dtsg` 族）、`lsd`、`jazoest`、`EAA*` 访问令牌与密码；未打印真实邮箱、真实成员姓名、真实数字 ID
- [x] 未落任何 `.har` / CDP 转储到仓库
- [ ] 装置仍在：`%TEMP%\bmrest-1202`（`cdp.mjs` + `r1..r10` 只读脚本 + 1 张截图），按约束 13 待三个子任务全跑完再**一次性**删除
- [ ] 契约文件 `.scratch/bm-management/bm-remaining-writes-contract.md` **尚未创建**：本轮 0 条 mutation 契约，先建空壳会把「未测」写成「已测」，故留到 A/B 至少一项跑通后按 §1/§2/§3 一次成文

---

## 7. 下一步（解除阻断后的最短路径）

1. 操作员登录 `{uid_b}` → 在**同一条 CDP 连接**上 `Fetch.enable('*graphql*')` 捕获接受请求：记录端点（`b-graph` vs `business.facebook.com/api/graphql/`）、鉴权形态（Cookie+`fb_dtsg` vs EAA）、`friendlyName`、`doc_id`、递归 `variables`（`business_id` / `invited_user_id` / 四个透传参数逐字段落位）、响应骨架。
2. 回切 `{uid_a}` → 人员表刷新 1 次只读回查（B 应出现在 `BusinessUser` 行）→ 1 次 `removeBmMember` → 1 次只读回查。
3. C 按 §4.3 的二选一处置。
4. 三节契约合并成文后，一次性清理 `%TEMP%\bmrest-1202` 与截图，并复核零残留。

---

**本文件零真实数字 ID、零邮箱、零成员姓名、零凭证。**
