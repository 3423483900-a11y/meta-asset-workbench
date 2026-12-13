# BM 待处理邀请撤销（`cancelBmInvite`）写入契约

> 单目标、单次、真实撤销：仅撤销刚创建的唯一 1 条待处理测试邀请（`{email}`），随后立即停止录制。
> 100% 脱敏：账号 / BM / 邀请 ID / 邮箱全部占位符；本文不含任何 Cookie、令牌或真实数字 ID。
> 采集日期：2026-12-02。采集装置：`不取消 ReceiveAsync + setTimeout 哨兵`（见 [invite-write-contract.md](./invite-write-contract.md) §9.3 / §9.7）。

---

## 1. 结论

| 项目 | 结论 |
| --- | --- |
| 端点 | `POST /api/graphql/`（`business.facebook.com`，与读取同源同路径） |
| 编码 | `application/x-www-form-urlencoded` |
| `friendlyName` | `BizKitSettingsRemovePendingUserMutation` |
| `doc_id` | `9598002093655175` |
| 与历史假设的差异 | 历史假设为 **Graph REST `DELETE`**；现网实测为**网页 GraphQL mutation**（POST + `friendly_name` + `doc_id`）→ 假设作废，按本条登记 |
| HTTP 状态 | `200`（未单独留存状态码，见 §6 注 1） |
| 触发次数 | **1 次**，点击确认后立即停录，无重试 |
| 撤销是否落库 | **已确认**：只读重载后 `{email}` 不在 DOM、待处理行 `0`、列表回到 3 条成员 |
| 成功判定 | `data.business_settings_remove_pending_user.removed_business_role_request_id` **存在且回显请求里的 ID**；成功路径**无** `errors` |

---

## 2. 请求契约（递归展开）

```json
{
  "operation": "cancelBmInvite",
  "channel": "browser-session",
  "strategy": "graphql-mutation",
  "method": "POST",
  "path": "/api/graphql/",
  "friendlyName": "BizKitSettingsRemovePendingUserMutation",
  "docId": "9598002093655175",
  "formKeys": ["av", "__user", "fb_dtsg", "lsd", "fb_api_req_friendly_name", "doc_id", "variables"],
  "variables": {
    "businessRoleRequestID": "string  // {invite_id}；标识「业务角色请求」，不是 user id、不是 invite 实体 id"
  },
  "variablesShapeNotes": [
    "顶层没有 input 包装层，也没有 businessID / email / taskID 等字段",
    "整条 mutation 只靠一个 ID 定位被撤销的邀请 → 该 ID 必须由列表行（或其行内菜单）取得",
    "ID 类型为 string（非 number）"
  ],
  "auth": {
    "mode": "cookie-session + in-body one-time tokens",
    "identityParams": ["av", "__user"],
    "bearer": "CONFIRMED_ABSENT_IN_CAPTURE"
  }
}
```

---

## 3. 回执契约（递归展开）

```json
{
  "envelope": {
    "data": {
      "business_settings_remove_pending_user": {
        "removed_business_role_request_id": "string  // 回显请求里的 {invite_id}"
      }
    },
    "extensions": {
      "is_final": true,
      "server_metadata": {
        "request_start_time_ms": "number [redacted]",
        "time_at_flush_ms": "number [redacted]"
      }
    }
  },
  "absentOnSuccess": [
    "errors",
    "code",
    "api_error_code",
    "severity",
    "requires_reauth",
    "message",
    "description"
  ],
  "notes": [
    "成功路径信封只有 data + extensions（与 invite 轮 14/14 样本一致）",
    "没有布尔型 success 字段；成功 = 该字段存在且与请求 ID 相等",
    "响应体内无邀请列表、无成员列表，撤销后不会顺带返回新列表"
  ]
}
```

---

## 4. UI 前置流程（撤销必需）

1. `latest/settings/business_users?business_id={bm_id}` → 列表里找到待处理行（状态列 `已邀请`）。
2. 行尾 `更多`（overflow）→ 菜单四项：`查看详情` / `分配资产` / `重发邀请` / `取消邀请`。
3. 点 `取消邀请` → 二次确认框：标题 `取消邀请？`，正文含 **目标邮箱 + BM 名称**（可用于点击前的主体校验）。
4. 确认框按钮：`取消`（放弃）与 `取消邀请`（发出 mutation）。

⚠️ `取消` 与 `取消邀请` 前缀相同，定位必须**精确等值匹配**，否则会把撤销点成放弃、或反过来。
⚠️ 菜单里 `重发邀请` 与 `取消邀请` 相邻，坐标点击前必须按文案取元素，禁止用固定偏移。

---

## 5. 撤销后的连带请求（自动，非人为）

撤销成功后客户端自动发一次列表分页查询以刷新表格：

```json
{
  "friendlyName": "BizKitSettingsPeopleTableListPaginationQuery",
  "docId": "28178642815148308",
  "variables": {
    "id": "string {bm_id}",
    "first": "number 10",
    "cursor": "null",
    "searchTerm": "string",
    "orderBy": "string",
    "asset_types": "null",
    "businessAccessType": "null",
    "businessAccountTypes": "null",
    "businessUserStatusType": "null",
    "permissions": "null",
    "isUnifiedSettings": "bool true",
    "shouldUseNewEmptyState": "bool false",
    "__relay_internal__pv__BizKitSettingsPeopleEmptyStaterelayprovider": "bool false"
  },
  "response": {
    "data.node.business_users_and_invitations.edges": "array（撤销后少一条）",
    "data.node.business_users_and_invitations.page_info.has_next_page": "bool false",
    "data.node.business_users_and_invitations.page_info.end_cursor": "string"
  }
}
```

实现提示：该刷新查询可作为撤销成功的**第二重证据**（`edges` 数量下降），但它本身是读操作，别把它当写回执。

---

## 6. 关键边界

1. **状态码未留存**：本轮只存了响应体骨架，未记 HTTP 状态码（无 429 / `code 613` 迹象，UI 侧走成功路径）。后续装置应把 `response.status` 一并记账。
2. **ID 语义**：`businessRoleRequestID` 是「业务角色请求 ID」，与成员 `businessUserID`、`BusinessUser.id` 都不是同一个东西；实现里必须分开存储，别互相顶替。
3. **无 input 包装层**：与 `inviteBmMember`（`variables.input.*`）不同，撤销是**扁平单键**，代码里不能复用同一个「取 input」的取值器。
4. **确认框是唯一的主体校验点**：mutation 本身不带 `business_id`，点错行就会撤错邀请；确认框里的邮箱 + BM 名称是唯一的可视化兜底。
5. **撤销不可撤销**：无回滚 mutation；误撤只能重新邀请（会换新 ID）。
6. **无 2FA / 无 `/checkpoint` / 无 CAPTCHA / 无 `2136001`**；登录态全程有效。
7. **只读复核**：撤销后仅做 1 次重载回查（`{email}` 不在 DOM、待处理行 0、行数 4 = 表头 + 3 名成员）。

---

## 7. 纪律核对

- [x] 单目标、单次 mutation、单邀请，无翻页、无重试、无批量
- [x] 未移除任何正式成员、未触碰其他邀请或其他 BM
- [x] 无 Cookie / `EAAB`·`EAAG`·`EAAI` / `fb_dtsg` / `lsd` / `jazoest` / `trace_id` / 密码
- [x] 无真实账号、BM、邮箱、邀请 ID（全占位符）
- [x] 原始抓包零落库：无 HAR、无 CDP 转储，仅内存提取骨架
- [x] 临时脚本目录整目录删除、临时标签已关、浏览器恢复原标签集合
