# 像素资产工作台 V1 真实模式接线改动汇总

本文档汇总三轮会话期间针对「Meta 资产管理 Chrome 扩展（Manifest V3）— V1（像素授权、接收与广告账户分配）」真实模式（Real Mode）传输层接线与线上联调准备所完成的架构设计、代码改动、测试补全与回归验证结果。

> 参考基线：[联调交接架构](HANDOFF-V1-ARCHITECTURE.md) · [业务术语表](../GLOSSARY.md) · [V1 需求规格](../.scratch/pixel-sharing/spec.md)

---

## 一、三轮会话工作脉络

| 轮次 | 核心工作 | 主要产出 |
| --- | --- | --- |
| **第 1 轮** | 基座代码审查与方案设计 | 通读 `extension/`、`tests/`、`qa/` 与 `docs/adr/0001–0003`，识别既有限制与双通道兼容约束，形成真实模式接线方案并待确认。 |
| **第 2 轮** | 全面实施与回归验证 | 落地 ADR-0004、MV3 动态请求头规则、`SessionProvider`、15 项业务接口真实传输接入、工作台角色/BM 选择器、10 项新增单元测试及全量 240 项单测 + 6 组 Chrome 157 验收通过。 |
| **第 3 轮** | 变更汇总归档 | 编写本汇总文档 [REAL-MODE-CHANGES-SUMMARY.md](REAL-MODE-CHANGES-SUMMARY.md)，串联全部新增与修改文件的技术细节与验收记录。 |

---

## 二、第 1 轮：基座审查结论与核心架构约束

1. **既有限制与架构演进冲突说明**
   - 既有 [ADR-0001](adr/0001-observation-and-replay.md) 与 [ADR-0002](adr/0002-operation-identifiers.md) 将真实模式限定为 `https://graph.facebook.com/` 公开接口与 OAuth Bearer 授权，不使用 `declarativeNetRequest`、浏览器 Cookie、`fb_dtsg` 或网页私有 `doc_id`。
   - 由于 Meta 跨 BM 像素分享属于灰度能力（官方 BM 网页前端「指定合作伙伴」按钮默认置灰），且原有 `live-reads.json` / `live-writes.json` 仅配置了 3 读 + 3 写，无法覆盖工作台所需的完整读写流程，因此确立了**「双通道兼容」**方案（详见 [ADR-0004](adr/0004-browser-session-transport.md)）。
2. **零回归关键约束**
   - **保留官方 Graph 通道与测试模式完全不动**：`extension/config/live-reads.json`、`extension/config/live-writes.json`、`graph-transport.mjs`、`public-graph.mjs`、`runtime-config.mjs` 保持原样，确保原有 230 项单元测试及 `qa/chrome-smoke.mjs`（依赖无授权时提示「缺少当前身份的 Graph 授权配置」）零回归通过。
   - **无网络探测与启动静默**：`SessionProvider` 仅通过 `chrome.cookies.get` 检查本地 `c_user` Cookie；未登录时不发起任何外网请求。`background.mjs` 启动注册 DNR 规则时不打印 `console.error`，满足 `qa/chrome-driver.mjs` 的零脚本错误、零外网请求断言。
   - **A 端权限分类边界**：`share-workbench.mjs` 的 `classify()` 仅在 `permissions` 明确包含 `false` 且 `pendingAgreement === null` 时才标记为待提交；因此 `readShareEvidence` 在读至末页仍未命中伙伴时返回 `{ advertise: false, analyzeEvents: false }, pendingAgreement: null`，命中伙伴但缺少 `permitted_tasks` 时返回 `{}` 以保持「权限待核验」。

---

## 三、第 2 轮：代码与文档改动明细

### 1. 新增文件（共 8 份）

| 文件 | 职责与核心导出/内容 |
| --- | --- |
| [0004-browser-session-transport.md](adr/0004-browser-session-transport.md) | 记录引入浏览器会话通道与 ADR-0001/0002 的冲突点、理由、安全边界（内存令牌、DNR 扩展域名隔离）及外置契约继承约定。 |
| [net-rules.mjs](../extension/net-rules.mjs) | 导出 `META_NET_RULE_IDS`、`buildMetaNetRules(extensionId)`、`registerMetaNetRules(api)`。构建 ID `1001–1004` 四条动态规则，仅作用于 `initiatorDomains: [extensionId]` 与 `resourceTypes: ['xmlhttprequest']`，分别为 `business.facebook.com`、`www.facebook.com`、`adsmanager.facebook.com`、`adsmanager-graph.facebook.com` 改写 `Origin`、`Referer` 与 `Sec-Fetch-Site`。 |
| [session-provider.mjs](../extension/session-provider.mjs) | 导出 `computeJazoest`、`extractWebTokens`、`extractEaabRedirect`、`extractEaabToken`、`extractEaagToken`、`detectAuthPageIssue`、`createSessionProvider`。实现 `c_user` 本地探测、`EAAI`/`fb_dtsg`/`lsd`/`jazoest`、`EAAB`（跟随仅限 `https://*.facebook.com` 的最多 3 跳 `window.location.replace`）和按 `bmId` 提取 `EAAG`；纯内存缓存（默认 10 分钟 TTL、按 `c_user` / `c_user:bmId` 隔离、并发 single-flight 合并），检测 `/login`、`/checkpoint`、HTTP 401/429 自动失效与熔断。 |
| [session-contracts.json](../extension/config/session-contracts.json) | 外置版本化（`version: 1`、`channel: "browser-session"`）真实操作声明表，定义 12 项读取与 3 项写入的接口路径、主/备令牌类型（`EAAI`/`EAAB`/`EAAG`）及可选原生 GraphQL 候选（`docId`、`friendlyName`）。 |
| [meta-session-transport.mjs](../extension/meta-session-transport.mjs) | 导出 `createMetaSessionTransport({ sessionProvider, fetchImpl })`。实现全部 15 项业务操作的真实请求、响应归一化、严格分页判断（仅 `has_next_page === true` 或合法同源 `paging.next` 续页）、`P1`/`C1` 业务编号核对、Graph/GraphQL 路线分发与分级错误映射（190/459/4/17/32/613/HTTP 429/401）。 |
| [net-rules.test.mjs](../tests/net-rules.test.mjs) | 验证 4 条 DNR 规则的域、请求头、`initiatorDomains` 隔离及幂等注册/降级跳过。 |
| [session-provider.test.mjs](../tests/session-provider.test.mjs) | 验证令牌正则解析、`jazoest` 校验和、未登录零网络探测、按账号/BM 内存缓存、并发合并、非 Facebook 跳转拦截及登录/安全验证/限流识别。 |
| [meta-session-transport.test.mjs](../tests/meta-session-transport.test.mjs) | 通过 `createEnvironment` 与 `WorkbenchSession` 端到端验证双通道路由优先级、A/B 端 15 项业务操作、分页与 `P1`/`C1` 业务编号铁律、GraphQL 路线及限流/安全验证错误映射。 |

### 2. 修改文件（共 8 份）

| 文件 | 改动内容 |
| --- | --- |
| [manifest.json](../extension/manifest.json) | `permissions` 新增 `"cookies"`、`"declarativeNetRequest"`；`host_permissions` 新增 `https://www.facebook.com/*`、`https://business.facebook.com/*`、`https://adsmanager.facebook.com/*`、`https://adsmanager-graph.facebook.com/*`。 |
| [background.mjs](../extension/background.mjs) | 引入 `registerMetaNetRules`，在 service worker 启动、`chrome.runtime.onInstalled` 与 `chrome.runtime.onStartup` 幂等同步 DNR 动态规则。 |
| [contract-adapter.mjs](../extension/contract-adapter.mjs) | 保留原有公开 Graph 契约校验 `supported()` 不变，新增 `sessionOperations` 白名单与 `supportedSession()`，在 `mode === 'live'` 下按 `contract.channel === 'browser-session'` 分流校验。 |
| [environment.mjs](../extension/environment.mjs) | 接收可选 `cookiesApi`，并行加载可选的 `config/session-contracts.json`；在未注入 `liveTransport` 且授权来源为 `chrome.storage.local` 时构建双通道真实适配器：有 `pixel.workbench.graph.v1` 时走官方 Graph 通道，否则检测到 `c_user` 时自动切换至 Browser Session 通道，两者均无时回落返回 `AUTH_MISSING`。 |
| [session.mjs](../extension/session.mjs) | 在 `WorkbenchSession.verify()` 中允许真实模式透传可选的 `role` 与 `bmId`（未提供时仍传 `{}`），支持概览页在真实模式下切换角色与 BM。 |
| [workbench.html](../extension/workbench.html) | 在 `#fixture-controls` 后新增 `#live-controls`（`hidden` 默认隐藏），包含 `#live-role`（A/B 角色选择）与 `#live-bm`（当前操作 BM 选择）。 |
| [shell.css](../extension/shell.css) | 将 `.wb-live-controls` 纳入与 `.wb-fixture-controls` 一致的响应式布局规则。 |
| [workbench.mjs](../extension/workbench.mjs) | 在环境偏好中读写 `liveRole` / `liveBmId`；新增 `syncLiveControls()`，在真实模式核验成功且返回 `businesses` 列表时渲染并显示 `#live-controls`（官方 Graph 模式及测试模式保持隐藏）；当存储的旧 `liveBmId` 不属于新登录 `c_user` 时自动回退到首项可见 BM 并重验一次；绑定 `#live-role` 与 `#live-bm` 的 `change` 监听触发重验。 |

---

## 四、浏览器会话通道 15 项业务接口接入总表

| 业务操作 | 类型 | 主/备令牌 | 真实路线与核心约束 |
| --- | --- | --- | --- |
| `verifyIdentity` | 读 | `EAAI` | 核对 `c_user` 与 `GET /v16.0/me`；拉取 `GET /v16.0/me/businesses`（`limit=700`）校验所选 BM 归属并返回可见 BM 列表 |
| `listPixels` | 读 | `EAAB` / `EAAI` | 分页拉取 `/{bmId}/owned_pixels` 与 `/{bmId}/client_pixels`，以像素业务编号 `id`（`P1`）作为 `businessId`，A 端按 ID 末页未命中附 `confirmedAbsent` |
| `listAdAccounts` | 读 | `EAAI` | `GET /v16.0/{bmId}?fields=owned_ad_accounts.limit(5000){...},client_ad_accounts.limit(5000){...}`（支持子边续页），提取真实业务编号 `account_id`（`C1`） |
| `checkShareSource` | 读 | `EAAI` | 从 `/me/businesses` 检查 `sharing_eligibility_status` 是否为 `enabled` |
| `checkShareTarget` | 读 | — | 遵守铁律 #4，不将伙伴搜索空命中判为外部 BM 不存在，返回 `{ scope: 'partners', exists: null }` |
| `readShareEvidence` | 读 | `EAAB` (+ `fb_dtsg`) | 查 `/{pixelId}?fields=assigned_partners.limit(100).business({sourceBmId}){account_id,name,permitted_tasks}` 及后续 `/agencies` 分页；支持在传入 `detailObjectId`（`OBJ1`）时辅查 `BizKitAssetAssignedPartnersListPaginationQuery`（`doc_id: 29190398123920880`）识别待处理协议 |
| `sharePixel` | 写 | `EAAB` / `EAAG` (+ `fb_dtsg`) | 默认 `POST /v16.0/{pixelId}/agencies`（固定 `ADVERTISE`、`ANALYZE`），支持配置切换 `BizKitSettingsAddPartnerToAssetMutation`（`doc_id: 27839253259098711`），由 `publicAcknowledgment` 区分 `direct` / `new-pending` / `merged-pending` / `pending-unclassified` |
| `listPendingAgreements` | 读 | `EAAG` / `EAAB` | 读取 `GET /v16.0/{bmId}/received_requests`，提取 `PENDING` 协议及像素编号列表 |
| `listAgreementAssets` | 读 | `EAAG` / `EAAB` | 读取协议资产清单，映射像素/主页/广告账户/未知类型并提取真实业务编号 `P1`（不代替以 `OBJ1`），严格以 `has_next_page === true` 为续页唯一条件 |
| `readAgreementStatus` | 读 | `EAAG` / `EAAB` | 读取 `GET /v16.0/{agreementId}` 状态，归一化为 `pending` / `accepted` / `rejected` |
| `acceptAgreement` | 写 | `EAAG` / `EAAB` (+ `fb_dtsg`) | 默认 `POST /v16.0/{agreementId}`（`request_status=APPROVE`），支持配置切换 `accept_invitation`（`doc_id: 6857625997606127`） |
| `readReceiverPermissions` | 读 | `EAAB` / `EAAG` | 查询 `GET /v16.0/{pixelId}?fields=id,name,permitted_tasks&business={targetBmId}`；缺明细时字段保留 `null` |
| `readAssignmentAccount` | 读 | `EAAB` / `EAAI` | 查询 `GET /v16.0/act_{adAccountId}?fields=account_id,name,account_status,disable_reason`，核对 `account_id === adAccountId` 并按 `account_status === 1` 判可操作性 |
| `readAssignmentRelation` | 读 | `EAAB` | 查 `/{pixelId}?fields=permissible_ad_accounts.limit(100).business({targetBmId}){account_id,name}` 及 `/shared_accounts` 分页，按 `C1` 比对 `account_id` |
| `assignPixel` | 写 | `EAAB` | `POST /v16.0/{pixelId}/shared_accounts`（`method=POST`、`business={targetBmId}`、`account_id={adAccountId}`） |

---

## 五、自动化回归验证结果

在最终代码编辑完成后，实测结果如下：

1. **单元测试全量回归**（Node.js `v24.22.1`，命令：`node --test "tests/*.test.mjs"`）
   - 总计 **240 项**：**240 项通过**，**0 项失败**，**0 项跳过**（含原基座 230 项 + 新增 10 项）。
2. **Chrome MV3 UI 自动化验收**（Chrome `157.0.8103.80`，全部退出码 `0`，观测窗口内工作台与扩展后台发起的 HTTP(S) 请求 `0`、脚本错误 `0`）：
   - `node qa/chrome-smoke.mjs` — 通过
   - `node qa/chrome-queue.mjs` — 通过
   - `node qa/chrome-lookup.mjs` — 通过
   - `node qa/chrome-share.mjs` — 通过
   - `node qa/chrome-accept.mjs` — 通过
   - `node qa/chrome-assign.mjs` — 通过

---

## 六、第 3 轮与后续线上联调备注

- 第 3 轮新增本汇总文档：[docs/REAL-MODE-CHANGES-SUMMARY.md](REAL-MODE-CHANGES-SUMMARY.md)。
- 后续使用已登录 Facebook 的 Chrome 环境开展 01–03 线上联调时，重点核对 B 端待接收协议读取（`listPendingAgreements` / `listAgreementAssets` / `readAgreementStatus`）的实际返回格式，如 Meta 返回走 BizKit 原生 GraphQL 端点，只需按抓包结构更新 [session-contracts.json](../extension/config/session-contracts.json) 与 [meta-session-transport.mjs](../extension/meta-session-transport.mjs) 对应解析分支并归档 01–03 正例证据。
