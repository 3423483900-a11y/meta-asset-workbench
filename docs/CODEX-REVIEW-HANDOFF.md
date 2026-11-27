# 真实模式线上联调阶段总结与问题交接（供 Codex 审批与修改）

本文档承接 [REAL-MODE-CHANGES-SUMMARY.md](REAL-MODE-CHANGES-SUMMARY.md)（240 项单测基线），汇总随后三轮「fb蓝标」Chrome 真机联调期间完成的全部代码调整、历次真实测试观测现象以及当前明面上的核心阻塞问题，供 Codex 审批后续架构边界并直接定位修复。

> 关联基线：[联调交接架构](HANDOFF-V1-ARCHITECTURE.md) · [V1 阶段复盘](V1-RETRO.md) · [领域验收规则](agents/domain.md#工程验收规则) · [ADR-0004](adr/0004-browser-session-transport.md)

---

## 一、当前基线与真机联调状态

### 1. 自动化回归基线
- **单元测试**（Node.js `v24.22.1`，`node --test "tests/*.test.mjs"`）：**245 / 245 通过**，失败 0、跳过 0（较上轮总结新增 5 项，全部基于 Mock）。
- **Chrome 157 MV3 UI 验收**（Chrome `157.0.8103.80`，`qa/chrome-smoke.mjs`、`chrome-queue.mjs`、`chrome-lookup.mjs`、`chrome-share.mjs`、`chrome-accept.mjs`、`chrome-assign.mjs`）：**6 / 6 全部退出码 0**，观测窗口内外部 HTTP(S) 请求 0、脚本错误 0。
- **01–03 真实线上正例证据**：仍为 **0**（未完成任何一次真实的 A 端分享提交、B 端协议接受或广告账户分配）。

### 2. 真机环境与资产现状
- **测试环境**：已登录 `business.facebook.com` 的「fb蓝标」Chrome。
- **测试资产**：
  - 来源 BM：`Zccxx05`（`1719891049557024`）
  - 像素 1：`番茄-1127-Zccxx05`（`1550661071458704`）
  - 像素 2：`1`（`1891046008583650`）
  - 目标 BM：`1140921411671310`
- **当前真实模式可用性**：
  - **已跑通**：扩展动态规则注册、登录态 `c_user` 识别、真实模式身份核验（`verifyIdentity`）、A 端 BM 选择与来源像素列表读取（`listPixels`）。
  - **仍阻塞（核心卡点）**：A 端发起「BM 间分享」在点击核对/提交阶段受阻，至今未真正拿到一次 `sharePixel` 线上回执或明确写入报错：
    - 像素 `1550661071458704`：被修复前残留的历史批次锁定，提示 `已跳过 · 原批次结果待核验，请先回查`；
    - 像素 `1891046008583650`：写前核对 `readShareEvidence` 持续抛出读异常，界面展示 `已跳过 · 权限待核验 · 读取失败，请重新核验`（在上一轮补丁后亦未改变）。

---

## 二、自 `REAL-MODE-CHANGES-SUMMARY.md` 之后的 3 轮代码调整明细

### 第 1 轮调整：消除登录/安全验证假阳性、补齐多级凭证兜底与 DNR 启动竞态
- **触发背景**：在「fb蓝标」Chrome 切换「真实模式」时，工作台直接报错「当前身份需要完成平台安全验证。业务操作已停用，可重新核验。」
- **问题根因**：`bootloader-endpoint` 等正常返回的 JS/JSON/HTML 中包含 `"checkpoint"`、`"two_step_verification"`、`"login"` 模块名，原 `detectAuthPageIssue()` 先于凭证提取执行宽泛正则扫包导致假阳性；同时 `verifyIdentity` 单点死绑 `EAAI`，且 Worker 异步注册 DNR 规则存在首请求竞态。
- **改动文件与内容**：
  - [net-rules.mjs](../extension/net-rules.mjs)：将 4 条 DNR 规则 `resourceTypes` 扩展为 `['xmlhttprequest', 'other', 'main_frame', 'sub_frame']`，新增 `ensureMetaNetRules()` 确保页面首次发请求前完成规则注册。
  - [session-provider.mjs](../extension/session-provider.mjs)：改为「优先提取有效凭证（`EAAI`/`EAAB`/`EAAG`/`fb_dtsg`）→ 仅当未取到凭证且 URL `pathname` 严格匹配 `/checkpoint|/two_step_verification|/login` 或包含对应 `<form>` 时才判拦截」；新增 `extractDtsgTokens()`、`getBusinessSettingsSession()`、`getDtsgTokens()`、`getIdentityToken()`，支持从 `bootloader-endpoint`、`business.facebook.com/settings/`、`adsmanager.facebook.com` 多源提取 `fb_dtsg`。
  - [session-contracts.json](../extension/config/session-contracts.json) 与 [meta-session-transport.mjs](../extension/meta-session-transport.mjs)：为 `verifyIdentity`、`listAdAccounts`、`checkShareSource` 增加 `EAAI → EAAB → EAAG → 原生 GraphQL (viewer.meta_business_scoping.business_scopes)` 多级兜底，并补充脱敏 `console.warn('[MetaWorkbench][Live]', ...)` 诊断日志。
  - [environment.mjs](../extension/environment.mjs)：在路由切换到 Browser Session 前 `await ensureMetaNetRules()`。
  - 测试更新：[net-rules.test.mjs](../tests/net-rules.test.mjs)、[session-provider.test.mjs](../tests/session-provider.test.mjs)、[meta-session-transport.test.mjs](../tests/meta-session-transport.test.mjs)（单测增至 242 项）。
- **真机验证结果**：身份核验与像素列表（2 颗像素）成功打通；但首次尝试分享 `1550661071458704` 时，界面落入「结果待核验（A 端暂无法核验 · 缺少投放广告、查看、分析事件数据）」，目标 BM 未收到邀请。

### 第 2 轮调整：写入错误透传、`sharePixel` 凭证/GraphQL 回退与合入 `V1-RETRO` 4 项加固
- **触发背景**：`suppress_http_code=1` 使 Meta 拒绝写入时仍返回 HTTP 200（JSON 内含 `error`），原 `classifyMetaError()` 对非 190/限流错误直接 `throw`，被 `ContractTransportAdapter` 吞成了 `RESULT_UNKNOWN`；同时需合入 [V1-RETRO.md](V1-RETRO.md) 的 4 项工程评审加固。
- **改动文件与内容**：
  - [session-contracts.json](../extension/config/session-contracts.json)：`writes.sharePixel` 调整为优先使用来源 BM 的 `EAAG`，`fallbackTokens: ["EAAB"]`。
  - [environment.mjs](../extension/environment.mjs#L109-L124)：`storageArea.get(CONNECTION_KEY)` 抛错时直接返回 `CONFIG_UNAVAILABLE`，不再静默回退到 Browser Session（落实 `V1-RETRO` 第 3 项）。
  - [meta-session-transport.mjs](../extension/meta-session-transport.mjs)：
    1. 写操作遇到 JSON `error` / `errors`（非 190/459/限流/目标停止码）时，不再 `throw`，而是返回 `ITEM_FAILED` 与格式化原文 `[code/subcode] error_user_msg || message`，并用 `console.warn('[MetaWorkbench][Live] <op> error:', body)` 打印原始回包。
    2. `sharePixel` 按 `EAAG → EAAB` 尝试 `POST /v16.0/{pixelId}/agencies`（`permitted_tasks: '["ADVERTISE","ANALYZE"]'`），遇到 `#10`/`#200`/`#3`/`#100`/`#803` 权限类错误自动回退到 GraphQL `BizKitSettingsAddPartnerToAssetMutation`（`doc_id: "27839253259098711"`，带 `fb_dtsg`）。
    3. 落实 `V1-RETRO` 第 1、2、4 项：统一严格分页 `normalizePageInfo()`；`readShareEvidence` / `readAssignmentRelation` 强制要求返回体包含 `assigned_partners` / `permissible_ad_accounts` 数组否则抛错；`acceptAgreement` / `sharePixel` 的 GraphQL 分支要求肯定回执确认；`listAgreementAssets` 禁止回退到包装对象 `row.id`。
  - 测试更新：[meta-session-transport.test.mjs](../tests/meta-session-transport.test.mjs)（单测增至 244 项）。
- **真机验证结果**：
  - 重测 `1550661071458704` 被旧批次 `unknown` 防重跳过（`已跳过 · 原批次结果待核验，请先回查`），未发新写入。
  - 换测新像素 `1891046008583650`，在写前 `readShareEvidence` 阶段即报错：`已跳过 · A 端暂无法核验 · 读取失败，请重新核验`。

### 第 3 轮调整：`readShareEvidence` / `readAssignmentRelation` 空嵌套边补查直连边与 `#100` 字段回退
- **触发背景**：第 2 轮加固中 `Object.hasOwn(first.data, 'assigned_partners')` 要求显式字段，推测 Meta Graph 对空嵌套边省略字段或对 `permitted_tasks` 报 `#100` 导致 `readShareEvidence` 抛出异常。
- **改动文件与内容**：
  - [session-contracts.json](../extension/config/session-contracts.json)：为 `readShareEvidence`、`readAssignmentRelation` 补充 `fallbackTokens: ["EAAG"]`。
  - [meta-session-transport.mjs](../extension/meta-session-transport.mjs#L799-L858)：`readShareEvidence` 遇到 `#100 permitted_tasks` 时剥离该字段重试；若节点响应仅含 `{ id: pixelId }` 且省略了 `assigned_partners`，则补查直连边 `GET /v16.0/{pixelId}/agencies?business={sourceBmId}&fields=id,name&limit=100`（`readAssignmentRelation` 对应补查 `/{pixelId}/shared_accounts`），要求明确返回 `data: []` 数组。
  - 测试更新：[meta-session-transport.test.mjs](../tests/meta-session-transport.test.mjs)（单测增至 245 项）。
- **真机验证结果**：重新加载扩展后重测 `1891046008583650`，依然在写前核对失败，进度抽屉展示：`已跳过 · 权限待核验 · 读取失败，请重新核验`（`sharePixel` 仍未发出）。

---

## 三、明面上的核心问题与卡点清单（待 Codex 审批与修复）

### 1. 【直接阻塞】`readShareEvidence` 真实报错被吞且未触发多令牌回退
- **错误被吞**：在 [contract-adapter.mjs](../extension/contract-adapter.mjs#L83-L89) 中，凡传输层对读操作 `throw Error`，统一吞掉具体原因并返回通用文案 `READ_FAILED: '读取失败，请重新核验'`。在 [share-workbench.mjs](../extension/features/share-workbench.mjs#L205) 中，预览阶段拿到 `!response.ok` 时再包装为 `权限待核验 · 读取失败，请重新核验` 并标为 `skipped`。结果操作员与调试界面均看不到 Meta 实际返回的 `[code/subcode]`、HTTP 状态码或缺失字段名。
- **回退逻辑有漏洞**：第 3 轮给 `readShareEvidence` 加了 `fallbackTokens: ["EAAG"]`，但 [meta-session-transport.mjs](../extension/meta-session-transport.mjs#L204-L234) 的 `resolveToken()` **只在「获取令牌本身失败」时才切换下一个令牌**。只要 `EAAB` 从页面成功提取出来，后续用 `EAAB` 请求 `/{pixelId}` 或 `/{pixelId}/agencies` 时若被 Meta 拒绝（例如 `#10`/`#200`/`#100`/`#803` 无权访问该资产或字段），**根本不会尝试切换 `EAAG` 重试**，而是直接 `throw` 导致 `READ_FAILED`。

### 2. 【核心写入未获验证】`sharePixel` 新链路至今零真机样本
- 像素 `1550661071458704` 被历史 `unknown` 批次拦截；像素 `1891046008583650` 在写前 `readShareEvidence` 即被跳过。
- 因此第 2 轮修改的 `sharePixel`（`EAAG → EAAB → GraphQL 27839253259098711` 与 `ITEM_FAILED` 错误透传）**在真实环境中尚未被触发过**，尚无法确认：
  - `POST /v16.0/{pixelId}/agencies` 在当前账号 + `EAAG`/`EAAB` 下能否成功，还是需要补传额外字段（如 `agency_id`、`business` 等）；
  - 回退到 `BizKitSettingsAddPartnerToAssetMutation`（`doc_id: 27839253259098711`）时，变量 `assetID` 是否**必须传内部对象 ID `OBJ1`** 而非业务编号 `P1`（当前代码是 `input.detailObjectId ?? input.pixelId`，而 `listPixels` 并未建立 `OBJ1` 映射）。

### 3. 【契约与需求冲突】`V1-RETRO` 严苛防重边界 vs A 端首次分享可行性
- [V1-RETRO.md](V1-RETRO.md#L21) 指出：仅凭伙伴列表未命中且缺少待接受协议独立读取证据时，不应直接断定 `pendingAgreement: null` 和权限全为 `false`，否则可能重复提交已有待接受协议的像素。
- 然而 [share-workbench.mjs](../extension/features/share-workbench.mjs#L33-L48) 的 `classify()` 规定：**只有当 `permissions` 明确含 `false` 且 `pendingAgreement === null` 时才可进入待提交队列**；只要 `pendingAgreement` 为 `undefined` 或权限为空对象 `{}`，就会被标为 `unverified` 全部跳过。
- 并且当前 `listPixels` 仅读取 Graph 边 `owned_pixels` / `client_pixels`，未获取 BizKit 的 `OBJ1` 映射，导致 `readShareEvidence` 中依赖 `input.detailObjectId` 查待处理伙伴的 GraphQL 分支（`BizKitAssetAssignedPartnersListPaginationQuery`）从未激活。
- 这意味着：**在没有 A 端可见的独立待接受协议查询契约前，要么严格遵守 `V1-RETRO` 导致 A 端永远无法发起首次分享，要么放宽 A 端对「未知待接受协议」的提交策略并依赖写回执/B 端合并。需要 Codex 明确审批产品与契约口径。**

### 4. 【队列状态死锁】历史 `unknown` 记录永久阻塞同像素重测，缺乏人工核销入口
- 在 [batch-queue.mjs](../extension/batch-queue.mjs#L441-L449) 中，只要本地存储的旧批次里存在 `status === 'unknown'` 的记录，`pendingReason()` 就会返回「原批次结果待核验，请先回查」，阻止任何新批次提交同一 `pixelId + targetId`。
- 同时在 [share-workbench.mjs](../extension/features/share-workbench.mjs#L90-L92) 中，A 端回查 `unknown` 项时若未看到目标 BM 已获权或明确在待接受协议中，仍返回 `{ kind: 'unknown' }`，导致该条 `unknown` 永远无法通过「刷新核验」变为可重发状态，界面上也没有提供「确认未生效并解除待核验锁定 / 清理测试批次」的操作入口。

### 5. 【验证盲区】245 项离线测试绿灯掩盖了多项未核实的线上真机契约
- 第 1–3 轮所有新增测试均基于手写 Mock 响应，不能替代真实 Meta 线上报文。当前仍缺少真实抓包实证的接口包括：
  1. `readShareEvidence` 在真机对 `1891046008583650` / `1550661071458704` 的实际请求 URL 与响应 JSON（当前是第 1 跳 `/{pixelId}?fields=assigned_partners...` 报错还是第 2 跳 `/{pixelId}/agencies` 报错未可知）；
  2. `sharePixel` 的 Graph 路线 vs GraphQL `27839253259098711` 真实可用性及参数（`P1` vs `OBJ1`）；
  3. B 端待接收协议读取（`listPendingAgreements` / `listAgreementAssets` / `readAgreementStatus`）目前预设的 `/{bmId}/received_requests` 仍属候选猜测路径，尚未在真实 B 端环境验证 Meta 是否开放该 Graph 边或必须改走 BizKit GraphQL。

### 6. 【可观测性不足】读操作失败缺乏面向联调的明细透出
- 目前写操作已将 Meta `error` 透传为 `ITEM_FAILED` 并在 Console 打印原包；但**所有读操作**（`readShareEvidence`、`listPixels`、`listAdAccounts`、`readReceiverPermissions`、`readAssignmentRelation` 等）在遇到 Meta 返回 JSON `error` 或缺字段抛错时，界面只显示「读取失败，请重新核验」，Console 中虽然在 `callAdsGraph` 打了 `graph-error`，但未清晰标注「是嵌套边还是直连边失败」「当前使用的令牌是 `EAAB` 还是 `EAAG`」「是缺字段抛错还是 Meta 明确报错」。

---

## 四、建议 Codex 审批与修改的推进顺序

1. **先抓包再改传输层（止损原则）**：
   - 在真机「fb蓝标」DevTools Network / Console 捕获 `1891046008583650` 点击「核对分享」时 `/{pixelId}` 与 `/{pixelId}/agencies` 的实际 HTTP 请求与响应 JSON，确认 `readShareEvidence` 的真实失败码及响应格式，再针对性调整字段与端点。
2. **统一读操作错误透传与请求级令牌回退**：
   - 在 `classifyMetaError()` 中对读操作遇到的显式 Meta `error`（非 190/限流）同样格式化 `[code/subcode] message` 并返回明确读错误（而非一律 `throw` 被吞成笼统提示），或由适配器透传细粒度消息。
   - 升级令牌执行策略：当 `EAAB` 在接口请求阶段报权限/访问错误（`#10`/`#200`/`#803`）时，自动用 `EAAG` 重试请求，而非仅在提取令牌为空时回退。
3. **审批并拍板 2 项业务状态机边界**：
   - **决策 A（`V1-RETRO` #1 与 A 端首次分享冲突）**：确认 A 端在伙伴边明确返回空数组 `[]` 且无可用 `OBJ1` 待处理协议证据时，是否允许视为 `pendingAgreement: null` 进入待提交（依赖 B 端或服务端并入），还是在 `listPixels` 接入原生 GraphQL 补齐 `OBJ1` 映射后再做待处理伙伴查询。
   - **决策 B（`unknown` 批次人工解锁）**：确认是否在进度明细或分享界面增加「确认未生效 / 允许重试」操作，使历史 `unknown` 项不再永久死锁同一像素。
4. **完成 A/B 端 01–03 真机联调与契约定稿**：
   - 在清理测试环境旧 `unknown` 批次后，完成 `1550661071458704` 与 `1891046008583650` 的 A 端分享实测、B 端待接收协议抓包定稿（`session-contracts.json`）与广告账户分配回查，并回填 [01](../.scratch/pixel-sharing/issues/01-share-permissions.md)、[02](../.scratch/pixel-sharing/issues/02-accept-agreement.md)、[03](../.scratch/pixel-sharing/issues/03-account-assignment.md) 线上证据。
