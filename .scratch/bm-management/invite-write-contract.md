# BM 成员邀请（`inviteBmMember`）写入契约

> 单目标、单次、真实写入：仅向唯一授权测试 BM 发起 **1 次**「基本权限（EMPLOYEE）」邀请，随后立即停止录制。
> 100% 脱敏：账号 / BM / 邮箱 / 邀请 ID 全部占位符；本文不含任何 Cookie、令牌或真实数字 ID。

---

## 1. 结论

| 项目 | 结论 |
| --- | --- |
| 写入端点 | `POST /api/graphql/`（`business.facebook.com`，与读取同源同路径） |
| HTTP 方法 | `POST`，`content-type: application/x-www-form-urlencoded` |
| 现网 `friendlyName` | `BizKitSettingsInvitePeopleModalMutation` |
| 现网 `doc_id` | `39532083969769717` |
| 历史端点 / `doc_id` | 仓库内 `session-contracts.json` 的 `writes` 段**尚无** `inviteBmMember` 条目 → 无历史 `doc_id` 可判 `RETIRED`；本次为首次现网取号 |
| HTTP 状态 | `200` |
| 触发次数 | **1 次**（单目标单邮箱，无重试） |
| 邀请是否落库 | **已确认落库**（2026-12-02 第 3 次运行，见 §9）：列表回查出现 1 行 `部分访问权限 基本权限 / 已邀请` |

---

## 2. 写入请求契约

```json
{
  "operation": "inviteBmMember",
  "channel": "browser-session",
  "strategy": "graphql-mutation",
  "method": "POST",
  "path": "/api/graphql/",
  "friendlyName": "BizKitSettingsInvitePeopleModalMutation",
  "docId": "39532083969769717",
  "auth": {
    "mode": "cookie-session + in-body one-time tokens",
    "identityParams": ["av", "__user"],
    "identityType": "str:numeric(len=14)",
    "bearer": "CONFIRMED_ABSENT_IN_CAPTURE"
  },
  "variablesShape": {
    "input": "object"
  },
  "variablesSubKeys": "CONFIRMED_ABSENT_IN_CAPTURE",
  "responseEnvelope": {
    "dataKey": "business_settings_invite_business_users",
    "errorCapableKeys": ["code", "errors", "api_error_code", "message", "description", "severity", "requires_reauth", "is_transient", "is_not_critical", "allow_user_retry"],
    "diagnosticKeys": ["fbtrace_id", "www_request_id", "debug_info", "debug_link", "query_path", "path", "server_metadata", "time_at_flush_ms", "request_start_time_ms", "mids"],
    "extensionsKeys": ["is_final"]
  },
  "knownAbsent": [
    "input 子键（email / role / taskIDs / assets）",
    "成功回执字段 id / success",
    "errors 数组内容与 code 取值",
    "api_error_code 取值"
  ]
}
```

依据：本次仅保留 `variables` 顶层键名与响应键集合（键名白名单），未留存任何值。

---

## 3. 请求体键结构（已观测）

`variables` 顶层只有一个键：`input`（`object`）。

`input` 内部子键在本次捕获中未留存 → 标 `CONFIRMED_ABSENT_IN_CAPTURE`（原因见 §6.3）。

表单其余参数（同源读取早已确认的形态）：`av`、`__user`、`fb_dtsg`、`lsd`、`fb_api_req_friendly_name`、`doc_id`、`variables`。本摘要不记录任何令牌取值。

---

## 4. UI 前置流程（写入必需，供实现参考）

写入并非单步表单，而是 4 步向导，只有最后一步触发 mutation：

1. **输入邮箱**：邮箱输入框 + 「临时访问权限」复选框；`下一步` 在邮箱未生效时为 `aria-disabled`。
2. **授予访问权限**：两组开关 —— 「部分访问权限 / 基本权限」与「完全访问权限 / 管理」。默认落到**管理**（完全访问权限），必须显式把「基本权限」打开、把「管理」关闭，才是 EMPLOYEE。
3. **分配资产**：可选（可 0 项）；EMPLOYEE 邀请无需分配生产资产。
4. **审核**：最终按钮文案为「使用 N 项资产邀请」，点击即发出 mutation。

---

## 5. 写入后回查（只读）

- 回查方式：重新只读加载 `latest/settings/business_users?business_id={bm_id}`。
- 结果：行数仍为 8，邮箱总数仍为 6，探测邮箱**未出现**（`probePresent=false`）。
- 结论：本次邀请**未在列表侧体现**。响应信封虽返回 HTTP 200，但包含 `errors` / `code` / `api_error_code` / `severity` 等可承载错误的键，实际取值未留存，故不能判定为成功。
- 依第 04 / 07 条，**未重试、未换邮箱重发**。

---

## 6. 关键边界 / 异常

1. **入口不带 `business_id` 会切到别的 BM**：直接打开 `latest/settings/business_users` 会被自动路由到会话里另一个 BM（`business_id` 非白名单值）。必须显式带 `?business_id={bm_id}`，否则任何写操作都会作用在错误主体上。
2. **默认权限是「管理」而不是「基本权限」**：向导第 2 步默认把完全访问权限打开；不显式降到基本权限就会发出管理员邀请。这是最容易出错的一步。
3. **响应体未留存**：为保证“一次写入即停”，写入响应只在内存中做了键名白名单提取，随后连接即断，未落盘任何原始响应；`input` 子键与成功回执字段因此缺失，全部按 `CONFIRMED_ABSENT_IN_CAPTURE` 标注，不做推测。
4. **身份参数长度与读取场景不同**：本次写入 `av` / `__user` 为 14 位数字字符串，此前读取场景为 15 位 → 说明该值随账号/上下文变化，**不可做定长断言**。
5. **测试邮箱使用保留域**：本轮使用 `bm-invite-probe@example.com`（RFC 2606 保留域，不可投递、不会触达任何真实用户）。此为占位地址，非真实业务邮箱。
6. **列表侧无变化不代表无副作用**：邀请可能处于待投递/待确认状态，也可能被服务端拒绝；两种情形在列表快照上均表现为“看不到新行”，必须结合响应体才能区分。
7. **UI 合成点击无效**：`element.click()` 对「授予访问权限」开关有效，但对向导底部按钮（下一页 / 邀请）无效，必须用 CDP `Input.dispatchMouseEvent`（moved → pressed → released）打真实指针事件。
8. **工具链陷阱**：PowerShell 5.1 读 UTF-8 无 BOM 脚本会把中文常量变乱码，导致内联 JS 的文案匹配全部失效 → 表达式统一走 base64 传入；`.NET ClientWebSocket` 取消待决 `ReceiveAsync` 会直接断连，超时判定必须用绝对截止时间而非单次接收超时；开启 `Runtime.enable` 后事件风暴会撑满发送缓冲造成假死，读写分离、按需 enable。
9. **安全闸门未触发**：无 2FA、无 `/checkpoint`、无 CAPTCHA、无 `2136001`、无 429 / code 613；写入前后登录态未失效。
10. **只读边界守住**：除该 1 次邀请外零写操作；未分配任何资产、未修改任何成员权限、未触碰其他 BM 或生产资产。

---

## 7. 纪律核对

- [x] 单目标、单次写入、单邮箱，无翻页、无重试
- [x] 无 Cookie / `EAAB`·`EAAG`·`EAAI` / `Page access_token` / `fb_dtsg` / `lsd` / 密码
- [x] 无真实账号、BM、邮箱、邀请 ID（全占位符）
- [x] 原始抓包未落盘：无 HAR、无 CDP 转储，仅内存提取键名白名单
- [x] 关闭本轮全部临时标签页，浏览器恢复原始标签集合
- [x] 辅助脚本已删除，`.scratch/bm-management/` 仅保留本文件与既有契约

---

## 8. 2026-12-01 补抓尝试（第 2 次，未写入）

- 动作：新建临时标签 → `Page.navigate` 到 `latest/settings/business_users?business_id={bm_id}`。
- 结果：导航被重定向到 `security/twofactor/reauth/?...type=avoid_bypass&twofac_next=<上述 URL>`，页面为「Confirm it's you with your authenticator app」6 位验证码。
- 处置：按抓包提示词第 06 条立即停手；未代填、未绕过、未重试。
- 影响：未发出 `BizKitSettingsInvitePeopleModalMutation`，`variables.input` 子键与成功回执仍为 `CONFIRMED_ABSENT_IN_CAPTURE`；`doc_id 39532083969769717` 本轮未获现网复核。
- 回查：未执行（停手即停手），未产生待处理邀请。
- 产物：未生成 HAR/CDP 转储；临时脚本目录整目录删除并复核不存在；浏览器恢复原 6 个标签。

---

## 9. 2026-12-02 第 3 次运行（真实写入 1 次，落库已确认）

> 单目标、单次、单邮箱；未重试、未换邮箱重发。仍为 100% 脱敏记录。

### 9.1 结果

| 项目 | 结果 |
| --- | --- |
| 目标 BM | `{bm_id}`（显式 `?business_id={bm_id}`，与白名单一致） |
| 目标邮箱 | `{email}`（可投递真实测试邮箱，非保留域） |
| 权限 | `基本权限`（部分访问权限）开、`管理`（完全访问权限）关 |
| 资产 | 0 项（审核页按钮文案即 `使用0项资产邀请`） |
| 触发次数 | **1 次**，点击后立即停止录制 |
| UI 回执 | 成功页 `邀请已发送`（30 天后过期提示） |
| 列表回查（只读重载） | **出现 1 行**：`{email}` / `部分访问权限 基本权限` / `已邀请` |
| 结论 | 邀请**已落库待处理**；§2 的「未确认落库」至此关闭 |

### 9.2 本轮未取到的东西（不猜）

| 项目 | 状态 | 原因 |
| --- | --- | --- |
| `variables.input` 子键骨架 | `CONFIRMED_ABSENT_IN_CAPTURE` | 见 §9.3 采集装置故障 |
| 请求 `postData`（含 `friendlyName` / `doc_id` / 令牌参数名） | `CONFIRMED_ABSENT_IN_CAPTURE` | 同上 |
| 成功回执 `data.business_settings_invite_business_users` 子键 | `CONFIRMED_ABSENT_IN_CAPTURE` | 同上 |
| `doc_id` 现网复核 | `UNVERIFIED_THIS_RUN` | 本轮无网络级证据；`39532083969769717` 仅来自 R3 观测，**不判 RETIRED**（无失效证据） |
| `errors[].code / api_error_code / severity` | `CONFIRMED_ABSENT_IN_CAPTURE` | 无响应体，且 UI 侧为成功路径 |

### 9.3 故障根因（重要，别再犯）

- 采集脚本在收流循环里对 `ReceiveAsync` 用了 `CancellationTokenSource.CancelAfter(1200ms)` 做短超时轮询；**取消待决接收即 Abort 整条 WS**（handoff §5.1 已明确记录该坑）。
- 点击「使用0项资产邀请」后约 1.3s 连接被自己掐断，`requestWillBeSent`（含 `postData`）与 `getResponseBody` 全部丢失 → 本轮只剩 UI 与列表级证据。
- 正确做法：**接收只给一次 25–30s 长超时**，用绝对截止时间判断是否该继续收；**永不在接收过程中取消**。本轮实现违背了这条，记录在案。

### 9.4 新增/修正的现网事实

1. **向导状态不可用 `aria-checked` 判读**：第 2 步进入时 `aria-checked` 报 `基本权限=true / 管理=false`，而截图显示两个开关**都是关闭**（灰、滑块在左）。判断开关必须以截图/像素为准（强化 handoff §5.8）。误判会导致「以为已选基本权限、实际未选」。
2. **两开关可同时为关**：此时底部 `下一页` 仍可点（非 disabled），向导允许在未选任何权限的状态下继续 —— 实现侧必须显式断言「基本权限=on 且 管理=off」再点最终按钮。
3. **输入框必须用真实输入事件**：`HTMLInputElement.prototype.value` setter + `input` 事件会被该组件丢弃（读回 `value.length === 0`，下一步按钮却已可点）；必须 `Input.insertText`（先真实点击聚焦）才能让受控输入生效。
4. **R3「200 但未落库」的解释**：同一 `friendlyName` / 路径 / 权限组合改投**可投递真实邮箱**后立刻落库 → 前次更可能是**服务端因邮箱不可投递（`example.com` 保留域）而拒绝**，而非「延迟生效」；拒绝发生在应用层，所以 HTTP 仍是 200。
5. **UI 流程可二次进入不写**：本轮为修正「基本权限」状态曾 `返回` → 重新填写 → 再次前进，全程 0 次 mutation；写操作只在最终按钮的那一次。

### 9.5 边界与异常

- 无 2FA、无 `/checkpoint`、无 CAPTCHA、无 `2136001`、无 429 / `code 613`；登录态全程有效（未出现 `security/twofactor/reauth` 重定向，与 §8 那次不同）。
- 运行期间浏览器里 2 个与本任务无关的标签页（Authenticator 欢迎页、Chrome 应用商店 2FA 扩展页）消失；本轮只新建/导航/关闭了自己的 1 个临时标签，未对其它标签做任何操作，故该变化来源未知，仅记录。
- 临时标签已关闭，浏览器恢复到任务开始时的 4 个业务标签（3 个 BM 设置页 + 1 个公共主页）。

### 9.6 输出纪律自纠

- 首次 DOM 探针把成员行按钮文本原样打印，导致 2 个真实成员邮箱出现在会话输出中（未写入任何文件、未入仓库）。此后所有探针改为只输出布尔/计数/占位符。仓库与 `.scratch/` 内零真实邮箱、零真实 ID（已扫描复核）。
- 未打印 Cookie、`EAAB`/`EAAG`/`EAAI`、`fb_dtsg`、`lsd`、`jazoest`、`trace_id`、密码。
- 采集产物零落盘：无 HAR、无 CDP 转储；临时脚本目录整目录删除并复核 `Test-Path=False`；系统临时目录内无 `*.har`。

### 9.7 收尾：只读复跑一次采集装置（验证修复，不涉任何写）

修正后的收流方式（**全程不取消接收**：先发一个 `setTimeout` 哨兵表达式，边收事件边等哨兵响应，之后才取 `getResponseBody`）在**纯页面加载**（只读）上跑通，抓到 14 条 `POST /api/graphql/` 的 `postData` + 响应体。由此得到一条可直接用于实现的现网事实：

- **成功响应的信封只有 `data` + `extensions`（14/14 样本）**：`code` / `errors` / `api_error_code` / `severity` / `requires_reauth` 等键在成功路径上**不出现**。
- 推论（标为推断，非观测）：§2 的 `errorCapableKeys` 属于**错误路径专用键**；R3 那次「HTTP 200 且信封含 `errors`/`code`/`severity`」因此**更像一次服务端拒绝**，而不是「延迟生效」——这与 §9.4 第 4 条（换可投递邮箱后立即落库）互相印证。
- 该复跑同样零写入、零点击，仅一次页面加载；临时标签已关，装置已删。

---

## 10. 2026-12-02 第 4 次运行：补齐 `variables.input` 与成功回执

> 单目标、单次、单邮箱；`基本权限` + 0 资产；触发 1 次后立即停录，随后仅 1 次只读重载回查。
> 采集装置：`不取消 ReceiveAsync + setTimeout 哨兵`（§9.7 已验证），本轮同时记账 HTTP 状态码。

### 10.1 结论

| 项目 | 观测值 |
| --- | --- |
| 端点 | `POST /api/graphql/`（`application/x-www-form-urlencoded`） |
| `friendlyName` | `BizKitSettingsInvitePeopleModalMutation` |
| `doc_id` | `39532083969769717` —— **与 R3 一致，仍生效，不判 RETIRED** |
| HTTP 状态码 | `200` |
| 触发次数 | **1 次**（无重试、无换邮箱） |
| 成功判定 | `data.business_settings_invite_business_users.business_role_requests[]` 非空，且 `[0].role_request_status = "PENDING"`；成功路径**无** `errors` |
| 列表回查 | 只读重载后该邮箱行 1 条、`已邀请` 存在，行数 5 |

### 10.2 请求 `variables` 递归骨架（全部子键 + 类型 + 常量）

```json
{
  "input": {
    "actor_id": "string[redacted len=15]",
    "client_mutation_id": "string[redacted len=1]",
    "business_id": "string[redacted len=16]",
    "business_emails": ["string[redacted len=24]  // [0] = {email}，长度 1"],
    "invite_origin_surface": "string[len=20 · 常量，值按脱敏策略隐去，见 10.5]",
    "assets": "array n=0  // 0 项资产时为空数组，不是 null",
    "auto_assign_access": "bool false",
    "business_account_task_ids": ["string 926381894526285  // 基本权限（EMPLOYEE）对应的唯一 task id"],
    "use_detailed_coded_exception": "bool true",
    "expiry_time": "number 0  // 0 = 不设过期（默认 30 天）",
    "is_spark_permission": "bool false",
    "client_timezone_id": "string[redacted len=13]"
  }
}
```

要点：

1. **`input` 是唯一顶层键**，11 个子键（10 标量/数组 + `business_emails`、`assets`、`business_account_task_ids` 三个数组）。
2. **权限完全由 `business_account_task_ids` 表达**：基本权限只带 **1 个** task id `926381894526285`；列表里管理员行是 5 个 task（`permitted_business_account_tasks[] n=5`）→ 这是 EMPLOYEE 与 ADMIN 的判别口径。
3. **`assets: []`**：0 资产是空数组。审核页按钮文案 `使用0项资产邀请` 与此对应。
4. **其它三个常量**固定为 `auto_assign_access=false`、`use_detailed_coded_exception=true`、`is_spark_permission=false`、`expiry_time=0`。
5. **不是可复用的幂等键**：`client_mutation_id` 长度 1（单字符），随请求变化，不能当去重键。

### 10.3 响应递归骨架

```json
{
  "data": {
    "business_settings_invite_business_users": {
      "business_role_requests": [
        {
          "expiration_time": "number[redacted]",
          "role_request_status": "string PENDING",
          "pending_business_sars": "array n=0",
          "id": "string[redacted len=16]  // {invite_id} = 撤销时的 businessRoleRequestID"
        }
      ],
      "results": "array n=0  // 成功时为空；错误明细在 errors 里，不在这里"
    }
  },
  "extensions": { "is_final": true },
  "absentOnSuccess": ["errors", "code", "api_error_code", "severity", "message", "description"]
}
```

要点：

1. **邀请 ID 就是 `business_role_requests[0].id`（len=16）**，与 [cancel-invite-contract.md](./cancel-invite-contract.md) 里 mutation 入参 `businessRoleRequestID` 同一个东西 → 列表行 → 撤销 的链路可以闭环，无需从别处取 ID。
2. `results: []` 恒为空数组（成功路径），别拿它判成功。
3. 响应**不回传**邮箱、权限、资产，只回请求主体 + 状态 + 过期时间。
4. 成功信封只有 `data` + `extensions`（与 §9.7 的 14/14 样本一致）。

### 10.4 与既有章节的差异（覆盖旧记录）

- §1 / §2 的 `variablesSubKeys: CONFIRMED_ABSENT_IN_CAPTURE`、`knownAbsent` 里的「input 子键」「成功回执字段 id / success」**本轮已补齐**，以 §10.2 / §10.3 为准。
- §2 `errorCapableKeys` 仍成立，但只在错误路径出现（成功路径 0 次命中）。
- §9.4 第 3 条（输入框需真实输入事件）得到复现；并补充：输入成功后邮箱会**变成 chip**（输入框 `value` 归零、出现 `×` 删除按钮），因此「读回 `input.value` 为空」**不代表没填**，判定要看 dialog 内 `innerText` 是否含该邮箱。

### 10.5 未取到的值与原因（不猜）

| 项目 | 状态 |
| --- | --- |
| `invite_origin_surface` 字面值 | `REDACTED_BY_POLICY`：值确实抓到，但脱敏白名单未包含该键 → 只留长度 20。**下一轮需把该键加入常量白名单**再抓一次即可钉死 |
| `actor_id` / `business_id` / `client_mutation_id` / `client_timezone_id` | 按第 10 条统一占位符化（本身是账号/主体/时区标识，不入档） |
| 邀请后 `errors[]` 的真实结构 | `CONFIRMED_ABSENT_IN_CAPTURE`：本轮成功，未产生 `errors` |

### 10.6 边界与异常

- 无 2FA、无 `/checkpoint`、无 CAPTCHA、无 `2136001`、无 429 / `code 613`；登录态全程有效。
- `aria-checked` 再次与像素不一致：进入第 2 步时它报 `基本权限=true`，截图显示两个开关**都是关**；点击一次后截图才变蓝。**结论：只信截图**（与 §9.4 第 1 条一致）。
- 本轮零多余写操作：向导内只前进，未分配资产、未改他人权限、未触碰其它 BM。
- 只读回查 1 次：`emailInDom=true`、含该邮箱的行 1 条、`已邀请` 存在、行数 5。

---

## 11. 2026-12-02 第 5 次运行：ADMIN（完全访问权限）邀请

> 单目标、单次、单邮箱；`管理` 开、`基本权限` 关、0 资产；触发 1 次后停录，仅 1 次只读重载回查。
> 同 `doc_id`、同 `friendlyName`，差异全在 `variables` 与回执状态。

### 11.1 结论

| 项目 | 观测值 |
| --- | --- |
| `friendlyName` | `BizKitSettingsInvitePeopleModalMutation` |
| `doc_id` | `39532083969769717`（与 §10 一致，**仍生效**） |
| HTTP 状态 | `200` |
| 触发次数 | **1 次** |
| 权限表达 | `business_account_task_ids` 长度 **10**（基本权限是 1） |
| 回执状态 | `role_request_status = PENDING_INTEGRITY_REVIEW`（**不是** `PENDING`） |
| 列表表现 | 该行显示 `须采取行动`，**不是** `已邀请` |

### 11.2 请求 `variables.input`（本轮常量白名单已生效）

```json
{
  "input": {
    "actor_id": "string[redacted len=15]",
    "client_mutation_id": "string[redacted len=1]",
    "business_id": "string[redacted len=16]",
    "business_emails": ["string[redacted len=24]  // {email}"],
    "invite_origin_surface": "string MBS_INVITE_USER_FLOW",
    "assets": "array n=0",
    "auto_assign_access": "bool false",
    "business_account_task_ids": ["string 926381894526285  // 仅首元素被骨架留存，见 11.4"],
    "use_detailed_coded_exception": "bool true",
    "expiry_time": "number 0",
    "is_spark_permission": "bool false",
    "client_timezone_id": "string 格式类别=IANA_TZ（不记具体城市）"
  }
}
```

- `invite_origin_surface` = **`MBS_INVITE_USER_FLOW`**：基本权限与完全权限两次邀请**同一个值**，是稳定的客户端常量。
- `client_timezone_id`：类别 `IANA_TZ`（形如 `Area/City`，具体城市不入档）。
- 其余常量与 §10.2 完全一致（`auto_assign_access=false`、`use_detailed_coded_exception=true`、`is_spark_permission=false`、`expiry_time=0`、`assets=[]`）。
- 权限档位口径：**`business_account_task_ids.length`** —— 1 = 基本权限（EMPLOYEE），10 = 完全访问权限（ADMIN）。

### 11.3 响应骨架（与 §10.3 的结构差异）

```json
{
  "data": {
    "business_settings_invite_business_users": {
      "business_role_requests": [{
        "expiration_time": "number",
        "role_request_status": "string PENDING_INTEGRITY_REVIEW",
        "pending_business_sars": [{
          "review_type": "string[redacted len=18]",
          "review_id": "string[redacted len=17]"
        }],
        "id": "string[redacted len=16]"
      }],
      "results": "array n=0"
    }
  },
  "extensions": { "is_final": true }
}
```

差异（第 12 条要求的复核）：

| 字段 | §10（基本权限） | §11（ADMIN） |
| --- | --- | --- |
| `role_request_status` | `PENDING` | **`PENDING_INTEGRITY_REVIEW`** |
| `pending_business_sars` | `n=0` | **`n=1`**，元素含 `review_type` + `review_id` |
| `business_role_requests[0]` 子键集合 | 4 个 | **6 个**（多出 `pending_business_sars[0].review_type` / `.review_id`） |
| `results` | `[]` | `[]`（不变） |

实现口径：成功 = `business_role_requests` 非空；**状态是三元而非布尔**（`PENDING` / `PENDING_INTEGRITY_REVIEW` / 错误路径走 `errors`）。UI 上 `PENDING_INTEGRITY_REVIEW` 的行显示 `须采取行动`，别把它当失败重发。

### 11.4 本轮未取全的字段（MATERIAL 缺口，不猜）

| 项目 | 状态 | 原因 |
| --- | --- | --- |
| `business_account_task_ids[1..9]`（9 个 ID） | `NOT_CAPTURED_THIS_RUN` | 骨架生成器对数组只保留首元素 + 长度（§10 同样问题，但那里 n=1 没暴露）；原始 `postData` 未落盘，事后无法补 |
| 重进向导读 React state 补偿 | 被平台拦住 | 同一邮箱已有待处理邀请 → 向导第 1 步直接禁用 `下一步` 并提示 `邀请这位用户的申请已发送。`（见 11.5），无法再进到权限步 |

修正办法（下次一条就够）：骨架生成器遍历数组**全部元素**（不只 `[0]`），或把 `business_account_task_ids` 单独原样保留。**不要**用别的 ADMIN 成员的 `permitted_business_account_tasks`（列表里只有 5 个，是展示口径，跟入参 10 个不是同一集合）。

### 11.5 边界与异常

1. **平台自带去重**：同一邮箱已有待处理邀请时，向导第 1 步 `下一步` 为 disabled，并显示 `邀请这位用户的申请已发送。` → **重复邀请在 UI 层就走不通**，不需要靠代码防重。
2. **开局无重复**：本轮开始时该邮箱在列表里 `rowsWithEmail=0` —— §10 那条待处理邀请（`PENDING`）在两次运行之间**从列表消失**，原因未观测（过期/被替换/后端清理均有可能），仅记录，不做推断。
3. **管理开关默认关**：进入第 2 步时两个开关都是关的（`aria-checked` 仍报 `基本权限=true`，与像素不符，第三次复现）→ 手动点 `管理` 后出现橙色安全提示 `为了业务资产组合的安全考虑，我们建议你限制…`，审核页显示 `完全访问权限：所有事项`。
4. **完整性审核**：ADMIN 邀请落库后进入 `PENDING_INTEGRITY_REVIEW`，行内状态 `须采取行动`；这不是失败，也**不要重试**。
5. 无 2FA / 无 `/checkpoint` / 无 CAPTCHA / 无 `2136001` / 无 429 / 无 `code 613`。
6. 只读回查 1 次：`emailInDom=true`、含该邮箱的行 1 条、行数 5。
7. 事后为补 state 重开过一次向导（**零写入**：只填邮箱、被 disabled 挡住、随即点 `取消` 关闭），未产生任何 mutation。

## 12. 2026-12-02 第 6 次运行：补齐 ADMIN `business_account_task_ids` 全 10 项（零写入读法）

> 目标：只补 §11.4 的缺口，不产生任何新邀请。做法：在「审核 → 使用0项资产邀请」提交前，用 CDP `Fetch` 域在 **Request 阶段**把请求暂停、读出 `variables`、随即 `failRequest` 阻断；请求从未离开浏览器。

### 12.1 结论

| 项目 | 观测值 |
| --- | --- |
| `friendlyName` | `BizKitSettingsInvitePeopleModalMutation` |
| `doc_id` | `39532083969769717`（与 §10 / §11 一致，**未变**） |
| 服务器可见写入 | **0 次**（请求在 CDP 层被阻断，UI 仅出现 `无法发送邀请`） |
| `business_account_task_ids` 长度 | **10** |
| `invite_origin_surface` | `MBS_INVITE_USER_FLOW`（与 §10/§11 一致） |
| 回执 | 本轮**无回执**（无请求送达，见 12.6） |

### 12.2 完整 `business_account_task_ids`（10 项，原样保留）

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

- 首元素 `926381894526285` 与 §11.2 记录一致，可确认是同一集合。
- **第 5 项 `6161001899617846786` 是 19 位**。§9/§11 的骨架生成器按「15–17 位数字」识别 ID，19 位元素被当成普通数字丢掉 —— 这才是「只剩 `[0]`」的另一半根因（§11.4 归因为「只保留首元素」，两者叠加）。生成器口径改为「数组逐元素原样保留」，不要再用位数正则。

### 12.3 请求 `variables.input`（本次全量）

键集合 12 个，与 §11.2 完全一致，仅数组补全：

`actor_id` / `client_mutation_id` / `business_id` / `business_emails` / `invite_origin_surface` / `assets` / `auto_assign_access` / `business_account_task_ids` / `use_detailed_coded_exception` / `expiry_time` / `is_spark_permission` / `client_timezone_id`

常量复核：`invite_origin_surface=MBS_INVITE_USER_FLOW`、`assets=[]`、`auto_assign_access=false`、`use_detailed_coded_exception=true`、`is_spark_permission=false`、`expiry_time=0`、`client_timezone_id` 类别 `IANA_TZ`。

### 12.4 零写入读法（装置配方，可复用）

1. `Fetch.enable`，pattern `{urlPattern:'*graphql*', requestStage:'Request'}`（**Request 阶段**，不是 Response）。
2. 走向导：`邀请人员` → 填探测邮箱 → `下一步` → `管理` 开 → `下一页` → `下一页`（0 资产）→ `审核`。
3. 点最终按钮（本轮文案 `使用0项资产邀请`），请求被暂停。
4. `Fetch.requestPaused` 的 `params.request.postData` 是 **form-urlencoded**，不是 JSON：
   - `new URLSearchParams(postData).get('variables')` → `JSON.parse` → `variables.input`；
   - `fb_api_req_friendly_name` / `doc_id` 也在同一个 form 里。
5. 取完立即 `Fetch.failRequest`（`Aborted`）→ 服务器零感知；UI 转 `无法发送邀请` 错误页（带 `重试` / `返回`）。
6. 收尾必须 `Fetch.disable`，并把非目标 graphql 请求 `Fetch.continueRequest` 放行，否则页面挂死。

**时机坑**：`Fetch.enable` 之前已经发出的请求拦不到；本轮第 1 次提交因解析失败重来一次，靠错误页上的 `重试` 命中同一请求（两次都被阻断，故仍是零写入）。稳妥做法是「先 enable 再点」，并轮询等 `Fetch.requestPaused`（250ms 起步、10s 上限）。

### 12.5 与 §11 的差异（新记录）

| 项目 | §11 | §12（本轮） |
| --- | --- | --- |
| `business_account_task_ids` | 仅 `[0]` | **全 10 项**（见 12.2） |
| 数据集口径 | 未定 | `CurrentBusinessUser.permitted_business_account_task_ids` 只有 **5** 项，与邀请入参 10 项**不是同一集合**，不可互相替代 |
| 19 位 ID | 未记录 | `6161001899617846786`，旧骨架必丢 |
| 写入 | 1 次真实写入 | **0 次**（提交前阻断） |
| 回执 `role_request_status` | `PENDING_INTEGRITY_REVIEW` | 本轮无回执可读（见 12.6） |

### 12.6 回执复核（第 12 条）

- `doc_id 39532083969769717`：**复现有效**，未变更、不判 RETIRED。
- `PENDING_INTEGRITY_REVIEW`：本轮没有送达请求，**因此没有新回执**。壳层侧仍复现该状态对应的行表现 —— 唯一授权测试 BM 的人员列表里仍有 1 行 `完全访问权限` + `须采取行动`（该行邮箱不是本轮探测邮箱，页面 `probePresentInBody=false`），与 §11 一致。
- 结论：`pending_business_sars` 的子键结构仍以 §11.3 为准，本轮不覆盖。

### 12.7 边界与异常

1. `aria-disabled` 继续撒谎：第 1 步 `下一步` 报 `true`，实际蓝色可点（第四次复现）。判定只看像素/文案。
2. `管理` 开、`基本权限` 关时两个开关可同时为关，`下一页` 仍可点（同 §11.5.3）。
3. 权限档位口径不变：`business_account_task_ids.length` —— **1 = 基本权限，10 = 完全访问权限**。
4. 探测邮箱用保留域（不投递），两次提交都被阻断，列表里查无此行 —— 零写入成立。
5. 无关警：无 2FA / 无 `/checkpoint` / 无 CAPTCHA / 无 `2136001` / 无 429 / 无 `code 613`。
6. 页面右上角出现过 `就快完成了 / 为帮助确保账户的安全，请验证你的账户` 被动提示条（非拦截式挑战），本轮未点击、未进入验证流。

### 12.8 未决（不猜）

- 这 10 项是**该 BM 的服务端可用任务集**还是**全局常量**：只观测了唯一授权测试 BM，无法区分；要判定需在第二个 BM 上重复 12.4（当前未授权，不做）。
- 10 项与 `permitted_business_account_task_ids` 那 5 项之间的映射规则（`mapBusinessAccountRoleIDToTaskID` 只有 4 条 case），本轮不展开。
