# ADMIN 邀请权限写入契约 · 第 6 次运行报告

> 单目标、单 BM、单次提交、**零写入**。
> 目标：补齐 `invite-write-contract.md` §11.4 的 MATERIAL 缺口 —— `business_account_task_ids` 全 10 项。
> 结果：已补齐，且全程没有让任何一个 mutation 离开浏览器。
> 全文 100% 脱敏：账号 / BM / 邀请 ID / 邮箱一律占位符 `{uid}` / `{bm_id}` / `{invite_id}` / `{email}`；纯数字平台常量原样保留。

---

## 1. 一句话结论

`BizKitSettingsInvitePeopleModalMutation` 在 `管理`（完全访问权限）档位下，入参 `business_account_task_ids` 是**固定 10 项常量数组**；本轮在提交前用 CDP `Fetch` 域把请求扣在浏览器里读出了全部 10 项，服务器零感知。

| 项目 | 值 |
| --- | --- |
| `friendlyName` | `BizKitSettingsInvitePeopleModalMutation` |
| `doc_id` | `39532083969769717`（与 §10 / §11 一致，未变） |
| 数组长度 | **10** |
| `invite_origin_surface` | `MBS_INVITE_USER_FLOW` |
| 服务器可见写入 | **0 次** |
| 只读回查 | 1 次 |

---

## 2. 完整 `business_account_task_ids`（10 项，原样保留）

```json
[
  "926381894526285",
  "603931664885191",
  "1327662214465567",
  "862159105082613",
  "6161001899617846786",
  "1633404653754086",
  "967306614466178",
  "2848818871965443",
  "245181923290198",
  "388517145453246"
]
```

要点：

1. 首元素 `926381894526285` 与 §11.2 记录一致 → 可确认是同一集合，不是新发现的新集合。
2. **第 5 项 `6161001899617846786` 是 19 位**。旧骨架生成器用「15–17 位数字」识别 ID，19 位元素被当成普通数字丢弃 —— 这是「只剩 `[0]`」的另一半根因（§11.4 只归因为「只保留首元素」）。生成器应改为**数组逐元素原样保留**，不要用位数正则。
3. 权限档位口径不变：`business_account_task_ids.length` —— **1 = 基本权限，10 = 完全访问权限**。

---

## 3. 请求 `variables.input`（本次全量骨架）

键集合 12 个，与 §11.2 完全一致，仅数组补全：

| 键 | 值 / 类型 |
| --- | --- |
| `actor_id` | `string[redacted]` |
| `client_mutation_id` | `string[redacted]` |
| `business_id` | `string[redacted]  // {bm_id}` |
| `business_emails` | `["string[redacted]"]  // {email}` |
| `invite_origin_surface` | `MBS_INVITE_USER_FLOW` |
| `assets` | `[]` |
| `auto_assign_access` | `false` |
| `business_account_task_ids` | `["926381894526285", … 共 10 项，见 §2]` |
| `use_detailed_coded_exception` | `true` |
| `expiry_time` | `0` |
| `is_spark_permission` | `false` |
| `client_timezone_id` | 类别 `IANA_TZ`（具体城市不入档） |

---

## 4. 零写入读法（核心装置配方）

### 4.1 原理

`Fetch` 域可以在**请求发出之前**把请求暂停住，此时 `postData` 已经完整成形。读出变量后 `failRequest` 直接掐掉，浏览器侧报网络错误，服务器永远收不到这条 mutation。

```
点击提交 → CDP Fetch.requestPaused → 读 postData → 解析 variables → fetch.failRequest → UI 显示「无法发送邀请」
```

### 4.2 步骤

1. `Fetch.enable`，pattern `{ urlPattern: '*graphql*', requestStage: 'Request' }`（**Request 阶段**，不是 Response）。
2. 走向导：`邀请人员` → 填探测邮箱 → `下一步` → `管理` 开 → `下一页` → `下一页`（0 资产）→ `审核`。
3. 点最终按钮（本轮文案 `使用0项资产邀请`）→ 请求被暂停。
4. `Fetch.requestPaused` 的 `params.request.postData` 是 **form-urlencoded**，不是 JSON：

   ```js
   const qs = new URLSearchParams(postData);
   const vars = JSON.parse(qs.get('variables'));      // → variables.input
   qs.get('fb_api_req_friendly_name');                 // BizKitSettingsInvitePeopleModalMutation
   qs.get('doc_id');                                   // 39532083969769717
   ```

5. 取完立即 `Fetch.failRequest({ errorReason: 'Aborted' })` → 服务器零感知。
6. 收尾必须 `Fetch.disable`，并把非目标 graphql 请求 `Fetch.continueRequest` 放行，否则页面挂死。

### 4.3 时机坑（别踩第二次）

- `Fetch.enable` **之前**已经发出的请求拦不到；本轮第一次提交因解析口径错了（把 form 当 JSON），只能靠错误页上的 `重试` 再命中同一请求 —— 两次都被阻断，所以仍是零写入，但这是多余的一次。
- 稳妥口径：**先 enable 再点**，并轮询等 `Fetch.requestPaused`（250ms 起步、10s 上限）。
- 走表单 `直接 POST` 的写法不可取：一旦拦截环节失效，就是真实邀请落地。

---

## 5. 与 §11 的差异（新记录）

| 项目 | §11 | 本轮（§12） |
| --- | --- | --- |
| `business_account_task_ids` | 仅 `[0]` | **全 10 项** |
| 数据集口径 | 未定 | `CurrentBusinessUser.permitted_business_account_task_ids` 只有 **5** 项，与邀请入参 10 项**不是同一集合**，不可互相替代 |
| 19 位 ID | 未记录 | `6161001899617846786`，旧骨架必丢 |
| 写入 | 1 次真实写入 | **0 次**（提交前阻断） |
| 回执 `role_request_status` | `PENDING_INTEGRITY_REVIEW` | 本轮无回执可读 |

---

## 6. 回执复核

- `doc_id 39532083969769717`：**复现有效**，未变更、不判 RETIRED。
- `PENDING_INTEGRITY_REVIEW`：本轮没有送达请求，**因此没有新回执**。壳层侧仍复现该状态对应的行表现 —— 唯一授权测试 BM 的人员列表里仍有 1 行 `完全访问权限` + `须采取行动`（该行邮箱不是本轮探测邮箱，页面 `probePresentInBody=false`），与 §11 一致。
- 结论：`pending_business_sars` 的子键结构（`review_type` / `review_id`）仍以 §11.3 为准，本轮不覆盖。
- 只读回查 1 次：列表 4 条数据（3 名成员 + 1 条既有 ADMIN 待处理行），无新增行。

---

## 7. 边界与异常

| # | 现象 | 结论 |
| --- | --- | --- |
| 1 | 第 1 步 `下一步` 的 `aria-disabled=true`，实际蓝色可点 | `aria` 撒谎第 4 次复现 → 判定只看像素/文案 |
| 2 | `管理` 开、`基本权限` 关时两个开关可同时为关，`下一页` 仍可点 | 与 §11.5.3 一致，按钮禁用态不可信 |
| 3 | 探测邮箱用保留域（不投递），两次提交都被阻断 | 列表查无此行 → 零写入成立 |
| 4 | 无 2FA / 无 `/checkpoint` / 无 CAPTCHA / 无 `2136001` / 无 429 / 无 `code 613` | 未触发任何安全验证流 |
| 5 | 页面右上角出现 `就快完成了 / 为帮助确保账户的安全，请验证你的账户` 被动提示条 | 非拦截式挑战，本轮未点击、未进入验证流 |

---

## 8. 未决（不猜）

1. 这 10 项是该 BM 的**服务端可用任务集**还是**全局常量**：只观测了唯一授权测试 BM，无法区分。要判定需在第二个 BM 上重复 §4.2（当前未授权，不做）。
2. 10 项与 `permitted_business_account_task_ids` 那 5 项之间的映射规则（`mapBusinessAccountRoleIDToTaskID` 只有 4 条 case），本轮不展开。
3. `PENDING_INTEGRITY_REVIEW` 的解除条件（人工审核 or 超时）仍无观测数据。

---

## 9. 纪律核对

| 约束 | 状态 |
| --- | --- |
| 单目标 / 单 BM / 显式 `?business_id=` | ✅ |
| 触发写 ≤ 1 次并立即停录 | ✅ 实际落地写入 **0 次** |
| 批量遍历 / 重试 | ✅ 无（唯一一次 `重试` 也是被阻断的读） |
| 输出脱敏 | ✅ 无 Cookie / `EAAB*` / `fb_dtsg` / `lsd` / `jazoest` / `trace_id` / 真实邮箱 |
| 产物不入仓库 | ✅ 抓包与脚本只在系统临时目录，结束整目录删除 |
| 页签 | ✅ 仍为原 4 个，无新建临时页签 |
| 契约落库 | ✅ 仅追加 `invite-write-contract.md` §12 |
