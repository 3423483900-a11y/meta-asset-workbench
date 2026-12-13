# 现网抓包与 HAR 验活手册

本手册规范 V2 阶段新增或变更 Browser Session 网页契约时的最小现网抓包流程。
上游依据：[GLOSSARY.md](../../GLOSSARY.md) · [领域文档](domain.md#工程验收规则) · [编码与架构规范](../../CODING_STANDARDS.md) · [ADR-0002](../adr/0002-operation-identifiers.md) · [ADR-0004](../adr/0004-browser-session-transport.md) · [ADR-0005](../adr/0005-browser-session-bizkit-dataset-semantics.md) · [ADR-0007](../adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) · [ADR-0008](../adr/0008-local-password-envelope-and-controlled-remember-exception.md)。

---

## 1. 铁律：先抓 1 次最小 HAR 验活，再写代码

1. **禁止盲信历史或静态猜测**：[ADR-0005](../adr/0005-browser-session-bizkit-dataset-semantics.md) 实测表明，静态分析得到的 `doc_id` 极易腐烂失效（如历史 `24040566188906095` 已失效并列入 `RETIRED_DOC_IDS`），且部分公开文档假设的字段（如 `permitted_tasks`、多资产共享协议对象）在 BizKit 现网实际响应中并不存在（`CONFIRMED_ABSENT_IN_CAPTURE`）。
2. **先验活后编码**：任何新 GraphQL `doc_id`、Mutation 或网页端点的接入，在写入 [session-contracts.json](../../extension/config/session-contracts.json) 与业务代码之前，**必须先通过 1 次最小只读或受控测试 HAR 完成现网验活**。
3. **单次最小捕获四要素**：
   - **请求标识**：`friendlyName` 与当前现网生效的 `doc_id`（以及目标端点路径、HTTP 方法）。
   - **入参结构**：脱敏后的 `variables` 键名、字段类型及固定常量（如过滤条件、权限任务枚举）。
   - **回执与否定证据**：真实响应路径、成功判定字段（如 `is_invite_sent === true`）与失败/策略拒绝字段，严禁凭 HTTP 200 臆测字段。
   - **分页与双 ID 字段**：确认 `page_info.has_next_page` / `end_cursor` 结构，以及业务编号与内部对象编号（如 `P1 ↔ OBJ1`、Profile ID ↔ 内部 `pageID`）的对应字段。
4. **失效即退役**：若现网抓包发现既有 `doc_id` 已失效，必须将其加入 [contract-adapter.mjs](../../extension/contract-adapter.mjs) 的 `RETIRED_DOC_IDS` 黑名单，严禁继续保留在配置或代码中。

---

## 2. DSH 单目标 15 行抓包提示词标准模板

在启动单次最小现网抓包前，复制以下 **15 行**标准模板并替换花括号占位符（一次仅限 1 个目标操作与 1 组授权测试资产）：

```text
01. 本次仅执行单目标最小现网抓包：{operation_name}（页面：{target_url_pattern}）。
02. 白名单账号与测试 BM：仅允许使用当前已登录测试账号 {uid} 与唯一授权测试 BM {test_bm_id}。
03. 白名单测试资产：仅允许读取或操作唯一测试资产 {test_asset_id}，严禁触碰任何其他 BM 或生产资产。
04. 严禁批量遍历或循环翻页，除验证分页游标结构外仅触发 1 次最小请求并立即停止录制。
05. 遇登录失效、密码重验或账号与 {uid} 不符时，保持当前前台页签并暂停自动化，主动通知操作员手动完成登录/验证并确认后再继续（严禁自动代填、关页或静默挂死）。
06. 遇 2FA 弹窗、/checkpoint、CAPTCHA 或 2136001 安全验证时，保持前台页签暂停并主动通知人工接管完成验证，待操作员确认后再继续（严禁代填、绕过或自动重试）。
07. 遇平台限流（HTTP 429 / code 613）或权限受限报错时，立即停手并记录状态码，严禁连续重发。
08. 仅捕获目标 GraphQL 请求的 friendlyName、doc_id、variables 键结构与最小业务响应字段。
09. 严禁在输出、笔记或仓库文件内打印 Cookie、EAAB/EAAG/EAAI 令牌、fb_dtsg、lsd 或密码明/密文。
10. 输出结果必须 100% 脱敏：所有账号、BM、资产 ID 与邮箱统一替换为 {uid}/{bm_id}/{asset_id}/{email}。
11. 若目标返回缺失预期字段，直接标注 CONFIRMED_ABSENT_IN_CAPTURE，严禁猜测或补全不存在的字段。
12. 若发现历史 doc_id 失效，明确标注 RETIRED 并记录新观测到的 doc_id 与 friendlyName。
13. 本次抓包产物（HAR/CDP 转储）禁止存入仓库目录，仅保留在临时会话中用于提取脱敏摘要。
14. 提取完脱敏契约摘要后，立即永久删除本地原始 HAR 与转储文件，并复核无敏感字段残留。
15. 最终仅回复：1) 脱敏契约摘要；2) 观测到的关键边界/异常；3) 原始 HAR 已删除确认。
```

---

## 3. 输入域名与 `variables` 递归提取纪律

1. **禁用 `@example.com` 等被 Meta 拦截的域名**：现网实测表明，Meta 服务端对 `@example.com` 等保留测试域名会前置拦截拒收，导致无法触发目标业务写操作或抓不到真实回执与 `doc_id`。现网抓包时必须使用真实可控的测试收件邮箱完成一次最小触发，随后在落盘的脱敏摘要与文档中统一替换为占位符 `{email}`。
2. **递归提取完整 `variables` 子键与类型**：禁止仅记录 GraphQL `variables` 的顶层键名（如仅写 `input`、`data`）。提取契约时必须**递归展开全部嵌套对象与数组元素**，完整记录每一层子键名、值类型（字符串/数字/布尔/`null`/枚举值）以及固定常量（如权限任务枚举、来源标识）。

---

## 4. Chrome DevTools 手工导 HAR + 本地脱敏提取（替代 DSH 备用路径）

当 DSH 自动化受限、页面频繁触发登录/密码重验/2FA 挑战或需要操作员直接在前台页签完成多步人工交互时，改用下述手工备用路径：

1. **打开独立测试浏览器配置**：启动专用于测试抓包的独立 Chrome 配置，打开 `DevTools → Network`，勾选 `Preserve log` 并关闭缓存或保留干净请求记录。
2. **人工完成验证并单次触发**：由操作员在前台页签手动完成登录、2FA 或密码重验后，仅执行 **1 次**目标业务操作（严禁批量遍历）。
3. **导出 HAR 至仓库外临时目录**：在 Network 面板右键 `Save all as HAR with content`，将 `.har` 文件保存到**仓库目录之外**的本机临时目录（严禁将 `.har` 写入仓库或工作区任何目录）。
4. **本地脱敏提取契约四要素**：在本地会话中读取该临时 HAR，定位目标 `friendlyName` 与 `doc_id`，递归展开完整 `variables` 子键、分页结构与真实业务回执字段，并将全部账号、BM、资产 ID、邮箱与令牌替换为 `{uid}` / `{bm_id}` / `{asset_id}` / `{email}` / `@token@` 后写入 `.scratch/<feature>/contracts.md`。
5. **立即永久删除原始 HAR 并跑门禁**：提取完成后立即永久删除临时 `.har` 文件（不移入回收站），并在仓库根目录执行 `node scripts/check.mjs --static-only` 确认脱敏零泄漏与契约零漂移。

---

## 5. 纯被动 CDP 脱敏监听与 2FA / NDJSON 抓包规范

当需要验证插件自身端到端流量（例如 `2136001` 验证链路、GraphQL 响应结构或 `i_user` 切号回执）时，采用**纯被动 CDP 脱敏监听**替代主动点击驱动：

1. **窗口分工与严禁代点**：
   - **窗口 A（`127.0.0.1:9222`）** 与 **窗口 B（`127.0.0.1:9223`）** 分别对应独立测试浏览器的诊断监听与前台真机操作；
   - 操作员在前台浏览器手动操作插件与完成登录/2FA，CDP 脚本仅挂载 `Network.requestWillBeSent` / `Network.responseReceived` 做**纯被动脱敏监听**，严禁代点按钮、自动填码或注入业务请求；
   - 写操作严格锁定白名单测试 BM 与测试公共主页，**严禁触碰任何真实广告账户**。
2. **`RelayModern` `@defer` NDJSON 多段响应合并与 `edge.*` 核对**：
   - BizKit 与个人主页 GraphQL 接口常返回按行分隔的多段 NDJSON 流（含 `@defer` 增量补丁）；提取契约时必须解析全部行并合并全部增量分片，严禁仅看首行 JSON 就误判字段缺失；
   - 核对人员、邀请或管理员列表时，必须同时检查顶层 `edge.*` 字段与 `node.*` 字段，避免遗漏位于 `edge` 层的元信息。
3. **`2136001` / 2FA 抓包脱敏纪律**：
   - 严禁在抓包摘要、日志或文档中输出真实 6–8 位验证码、`encrypted_context` 原文或原始 `shared_prefs_data` 载荷；
   - 仅允许记录脱敏结构与元数据字段：`codeLength`、`valueShape`、`sharedPrefsDataType`、`avType`、`userType`、`avEqualsUser`（以及平台数字错误码与占位符 `@opaque_context@` / `@opaque_shared_prefs@`）。

---

## 6. 脱敏契约摘要示例格式

抓包完成后，仅将下述格式的脱敏摘要沉淀至对应 `.scratch/<feature>/contracts.md`（严禁包含任何真实数字 ID、邮箱或凭证）：

```json
{
  "operation": "{operation_name}",
  "channel": "browser-session",
  "strategy": "graphql",
  "friendlyName": "{friendly_name}",
  "docId": "{doc_id}",
  "variablesShape": {
    "businessID": "{bm_id}",
    "assetID": "{internal_obj_id}",
    "inviteeEmail": "{email}",
    "cursor": null
  },
  "authHeader": "Bearer @token@",
  "responseEvidence": {
    "pageInfoPath": "data.node.page_info",
    "businessIdField": "primary_container_id",
    "internalIdField": "id",
    "ackField": "is_invite_sent"
  }
}
```

---

## 7. 即删 HAR 与零凭证复核清单

每次抓包结束并提交变更前，操作员与 Agent 必须逐项核对：

- [ ] **脱敏摘要已提取**：已将 `friendlyName`、`doc_id`、脱敏 `variables` 结构、分页路径与业务回执字段整理为纯占位符摘要。
- [ ] **原始 HAR 已永久删除**：所有 `.har`、CDP 原始网络转储及临时响应日志文件已从本机及仓库目录中**立即永久删除**（不得移入回收站或提交暂存区）。
- [ ] **零凭证与零真实 ID 复核**：人工核对新增或修改的文档、配置与 `.scratch/` 记录中，无真实 Cookie（`c_user`、`xs`）、无 `EAAB`/`EAAG`/`EAAI` 令牌、无 `fb_dtsg`/`lsd`/`#PWD_BROWSER:5` 密文、无真实 6–8 位验证码、无 `encrypted_context` 原文、无原始 `shared_prefs_data` 载荷、无真实邮箱、无真实业务数字 ID。
- [ ] **配置外置合规**：新 `doc_id` 仅写入 [session-contracts.json](../../extension/config/session-contracts.json)，`extension/**/*.mjs` 无任何硬编码 `doc_id` 且无退役黑名单碰撞。
- [ ] **静态门禁通过**：运行 `node scripts/check.mjs --static-only` 退出码为 `0`。
