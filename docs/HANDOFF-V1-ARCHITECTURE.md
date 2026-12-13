# 像素资产工作台 V1 联调交接

`integration/pixel-v1` 交付的是可直接加载的 Chrome MV3 扩展。安装目录为仓库根目录下的 `extension/`。在两个独立 Chrome 配置中分别打开工作台，A 端核实分享方身份，B 端核实接收方身份。01–03 分别验收真实分享、接受及分配。自动化回归使用临时配置和受控响应。线上成功以协议、权限或账户关联的实际回查为依据。[安装说明](../README.md) · [业务术语](../GLOSSARY.md) · [任务依赖](../.scratch/pixel-sharing/ticket-breakdown.md)

## 一次操作的调用顺序

1. 扩展图标打开或聚焦工作台。后台负责打开页面，批次由页面持有。切换到别的标签页可继续执行；关闭页面后，重开需要核对身份并手动继续。
2. `start()` 加载功能注册表和读写配置。`WorkbenchSession.verify()` 调用 `verifyIdentity`，以核实的账号、BM、角色和模式构造业务上下文。
3. 功能的 `mount()` 接收会话包装后的适配器。列表、预查、提交和回查都调用稳定的业务操作名。切换功能会终止视图读取；切换身份、模式或关闭工作台会终止会话。
4. A 端分享及 B 端分配使用串行队列。B 端接受按共享协议单独锁定，提交前第二次读取整份资产清单，提交记录先落盘，再发送。回执只说明此次提交的可见结果，权限和关联由业务层分别判定。[队列决策](adr/0003-serial-queue.md) · [契约决策](adr/0002-operation-identifiers.md)

## 适配器接口

`new ContractTransportAdapter({mode, reads, writes, transport})` 接收版本化的操作表和传输实现。`createEnvironment(options).then(env => env.adapterFor(mode))` 是创建入口。页面业务使用 `session.adapter`，从而保留身份校验、平台暂停和取消能力。下面的 `T` 代表对应操作的数据类型。

```ts
type Mode = 'live' | 'fixture'
type Context = {
  accountId: string, accountName?: string, bmId: string, bmName?: string,
  role: 'A' | 'B', mode: Mode
}
type Failure = { ok: false, code: string, message: string, retryAt?: number }
type Result<T> = { ok: true, data: T } | Failure
// 同步检查操作的配置。会话包装器同时检查当前暂停状态。
availability(operation: string): Result<object>
execute<T>(operation: string, input: object, context: Context | {},
           options?: { signal?: AbortSignal }): Promise<Result<T>>
// 单元测试在构造处注入 transport，或在 createEnvironment 注入 liveTransport。
transport({operation, input, context, signal, contract}): Promise<Result<unknown>>
```

例如，在 B 端功能的 `mount({adapter, context, signal})` 中，可对界面已选中的像素和广告账户做一次只读关联核查。若 `ok === false`，用 `code` 与 `retryAt` 处理暂停或失败；若成功，核对范围和业务编号后再展示 `linked`。

```js
const result = await adapter.execute('readAssignmentRelation', {
  targetBmId: context.bmId,
  pixelId: selectedPixel.businessId,
  adAccountId: selectedAccount.businessId
}, context, { signal })
```

表中列出调用参数与成功返回的 `data`。ID 在 JS 中使用字符串。像素与广告账户的跨端比对使用界面业务编号 P1、C1。只有在当前账号、BM、资产类型与业务编号均匹配时，才能按既有映射用内部编号读取详情。

| 共用数据 | 字段与解释 |
| --- | --- |
| 像素或广告账户行 | `{businessId, name?, assetType?}`。协议资产须有 `assetType`。可选 `id` 搭配 `detailMapping:{accountId,bmId,assetType,businessId,objectId}` 表示详情映射。 |
| 列表页 | `{items: Row[], page_info:{has_next_page:boolean,end_cursor:string\|null}}`。第一次传 `cursor:null`。仅当 `has_next_page === true` 才续页，此时须有未用过的游标。缺页、循环或标志缺失时，保留已读内容并显示完整性未知。 |
| 投放权限 | `permissions:{advertise,analyzeEvents}`，每项为 `true`、`false` 或未知（缺省或 `null`）。两项均真才认定具备所需投放权限。 |
| 分享项 | `{sourceBmId,targetBmId,pixelId}`。分配项使用 `{targetBmId,pixelId,adAccountId}`。两者都逐项核对业务编号。 |

| 读操作名 | input | data / 使用位置 |
| --- | --- | --- |
| `verifyIdentity` | 实际模式 `{}`，初始上下文 `{}`；测试模式 `{mode,role,scenario}` | `{accountId,accountName?,bmId,bmName?,role}`。会话附加模式，返回 `{ok:true,context}`。 |
| `listPixels` | `{cursor,businessId?}` | 像素页。A 端按单个编号搜索时，只有末页附 `confirmedAbsent:{accountId,bmId,businessId,assetType:'pixel'}` 且身份对应才显示明确查无。 |
| `listAdAccounts` | `{cursor,businessId?}` | 广告账户页。按当前身份的可见范围查找。 |
| `listPendingAgreements` | `{cursor,agreementId?,sourceBmId?,pixelId?}` | 行为 `{agreementId,sourceBmId,sourceBmName?,pixelIds}` 的协议页。命中筛选后，需单独打开详情。 |
| `listAgreementAssets` | `{cursor,agreementId,businessId?,assetType?}` | `{agreementId,items,page_info}`。接受时仅按 agreementId 从首页重读；每页协议编号须相同。 |
| `checkShareSource` | `{sourceBmId}` | `{sourceBmId,allowed:boolean}`。来源受限后，须核实当前来源恢复资格才能解除。 |
| `checkShareTarget` | `{sourceBmId,targetBmId}` | `{sourceBmId,targetBmId,scope,exists:boolean\|null}`。只有 `scope:'cross-business'` 才能证明目标存在或查无；`partners` 只描述已有伙伴范围。 |
| `readShareEvidence` | 分享项 | 分享项及 `permissions`。公开伙伴列表给出 `agencyListed`，逐项权限可能为空。扩展读契约支持 `pendingAgreement:{agreementId,sourceBmId,targetBmId,status:'pending',pixelIds}`。明确查无返回 `null`，字段缺失表示未知。 |
| `readAgreementStatus` | `{agreementId,targetBmId}` | `{agreementId,sourceBmId,targetBmId,status,receiptId?}`。状态为 `pending`、`accepted` 或 `rejected`。接受前核实双方与协议，未知提交结果先回查状态。 |
| `readReceiverPermissions` | `{targetBmId,pixelId}` | `{targetBmId,pixelId,permissions}`。接受完成后以及分配前，由 B 逐颗核实。 |
| `readAssignmentAccount` | `{targetBmId,adAccountId}` | `{targetBmId,adAccountId,operable:boolean,reason?}`。区分不可操作与身份待核验。 |
| `readAssignmentRelation` | 分配项 | 分配项及 `{scope:'pair',linked:boolean}`。只有身份及组合匹配时，明确的 `true` 才能记「已关联」。 |

| 写操作名 | input | 成功回执与后置核验 |
| --- | --- | --- |
| `sharePixel` | 分享项及 `permissions:['advertise','analyzeEvents']`，可附与双方 BM 对应的写前关系 `priorRelationship` | Graph 确认后返回分享项、`acknowledged:true`、`outcome`，待接受还含 `pendingRequestId`。旧契约可返回匹配本项的 `receiptId`。B 端需核实包含 P1 的协议或其两项权限；A 证据不足显示「A 端暂无法核验」及核验时间。 |
| `acceptAgreement` | `{agreementId,sourceBmId,targetBmId,pixelIds:string[]}` | Graph 确认后返回对应协议、双方 BM 和 `acknowledged:true`。旧契约可返回 `{agreementId,sourceBmId,targetBmId,status,receiptId}`。业务层按最后确认清单逐颗回查；不完整、混合或未知类型的协议停用接受。 |
| `assignPixel` | 分配项 | Graph 确认后返回分配项及 `acknowledged:true`。旧契约可返回分配项及 `receiptId`。重新读取同一对 P1/C1 的关联后才标记完成。 |

### 公开 Graph 路径与联调证据

| 公开接口 | 用途 | 验收依据 |
| --- | --- | --- |
| `POST /{pixel_id}/agencies` | 向目标 BM 分享，固定授权任务为 `ADVERTISE`、`ANALYZE`。 | 有获批关系时可直接共享；既有待接受关系会收纳本次像素；新关系会创建待处理请求。只返回 `pending_request_id` 时还要核对写前关系，才能区分并入与新建。 |
| `GET /{pixel_id}/agencies` | 查像素关联的伙伴。 | 命中伙伴只能确认关系。权限要有逐项证据，伙伴列表也不能证明任意目标 BM 是否存在。 |
| `POST /{request_id}` | 由 B 管理员批准经核实的共享请求。 | 关联请求编号、整份协议、两次资产快照及接受回执。协议接受成功后，B 对个别像素的权限可能仍待验证。 |
| `POST /{pixel_id}/shared_accounts` | B 将已获相应权限的像素分配给一个广告账户。 | 随包 v24.0 配置按 SDK 传 `business`、`account_id`。用同一对业务编号验收关联。 |
| `GET /{pixel_id}/shared_accounts` | 按 B 的范围回查该像素关联的广告账户。 | 匹配 C1 时可确认关联；无匹配时还需确认读取范围及分页完整性。 |

分享回执的判定要求 Graph 返回 `success:true`。适配器把请求上下文随结果带回；只有 Meta 实际提供的请求编号可以作为远端请求编号。

| 返回的 outcome | 收到的响应与提交前证据 |
| --- | --- |
| `direct` | 回执没有 `pending_request_id`，按直接共享处理，仍需单独回查两项权限。 |
| `merged-pending` | 回执含有效待处理编号，`priorRelationship:{sourceBmId,targetBmId,status:'pending',requestId}` 指向相同双方及同一请求。同一批中较早的像素已取得该目标的相同待处理编号时，也可确认本项并入。 |
| `new-pending` | 回执含有效待处理编号，已核实双方的写前关系为 `{sourceBmId,targetBmId,status:'none'}`，此前没有待处理编号。 |
| `pending-unclassified` | 回执含有效待处理编号，现有证据不足以区分并入或新建。此时保存 `pendingRequestId`，可在 B 端关联协议。 |

批次预览时若读到了关系证据，队列会在该项实际发送前重新读取，恢复批次时也执行这一步。「新建」依据写前与写后两次观测推断，两次请求之间其他操作员仍可能改变关系。以两颗像素为例，若首颗新建协议，随后一颗返回同一待处理编号，进度明细分别显示「新建待接受协议」和「并入已有待接受协议」。

工作台执行之前，先确认所用操作具备真实读契约。当前随包只配置了身份、伙伴关系、账户关联三项读取及上述三项写入。01 的分享界面还需要 `listPixels` 和可区分两项权限、待接受状态的证据；02 需要 `listPendingAgreements`、`listAgreementAssets`、`readAgreementStatus` 和 `readReceiverPermissions`；03 需要 `listPixels`、`listAdAccounts`、`readAssignmentAccount` 和 `readReceiverPermissions`。按相应工作台的 `availability()` 查看首个缺项。只具备这五个 Graph 接口时，整条线上 UI 流程仍无法完成。01–03 各自归档写前、回执、写后证据及版本。[候选与正例字段](../.scratch/pixel-sharing/prototype-write-contracts.json) · [Meta 分享指南](https://developers.facebook.com/docs/business-management-apis/business-asset-management/guides/business-pixel-sharing/) · [Meta SDK 24.0.0](https://github.com/facebook/facebook-python-business-sdk/blob/24.0.0/facebook_business/adobjects/adspixel.py)

### 错误与恢复

| code | 工作台动作 |
| --- | --- |
| `ITEM_FAILED` | 明确只影响本项时标为失败，继续其他项。写后回查报错时，原写入的结果仍待核验。 |
| `TARGET_BM_NOT_FOUND` | 停止该目标 BM 的后续分享。保留待发项，操作员修正目标后重新核对。 |
| `SOURCE_RESTRICTED` | 暂停该来源的分享。经 `checkShareSource` 核实恢复后才允许继续。 |
| `ACCOUNT_UNAVAILABLE`、`ACCOUNT_FORBIDDEN` | 分配队列跳过该目标广告账户的剩余未发项，继续其他账户。 |
| `AUTH_MISSING`、`AUTH_EXPIRED`、`LOGIN_REQUIRED`、`IDENTITY_UNVERIFIED`、`SECURITY_CHALLENGE` | 暂停同一模式、账号和 BM 下的操作。重新核实授权或身份后，由操作员手动继续。 |
| `RATE_LIMITED` | 暂停。若响应携带 `Retry-After`，保存 `retryAt`（Unix 毫秒时间戳），等待期结束后手动继续。 |
| `RESULT_UNKNOWN`、`READ_FAILED` | 写入结果不明时保留已发记录，先回查。读取失败时保留读失败的范围。 |
| `AGREEMENT_REJECTED`、`AGREEMENT_CHANGED`、`ALREADY_ACCEPTED` | 明确拒绝可记录为拒绝。协议变更重新确认；已接受或结果不确定时回查协议状态。 |
| `INVALID_INPUT`、`SCOPE_DENIED`、`CROSS_BUSINESS_UNAVAILABLE` | 核对参数、身份和预查范围。按数字 BM ID 回退提交仍须满足其他预查。 |
| `CONTRACT_UNCONFIGURED`、`CONTRACT_VERSION_MISMATCH`、`CONFIG_UNAVAILABLE` | 按操作名定位缺少、版本不符或损坏的契约。受影响的动作禁用。 |
| `CONFIG_INVALID`、`BM_UNVERIFIED` | 前者检查本地 Graph 地址、账号、BM、角色与保留字段。后者核对当前 bearer 可访问的 BM 范围，身份未核实前业务入口停用。 |

HTTP 429 或 Graph 码 4、17、32、613 会触发限流。Graph 错误 190 的子码 459 表示安全验证，普通 190 或单独的 HTTP 401 表示授权失效。针对业务对象的错误由已核实的码或「码.子码」映射判定。仅有通用错误或超时，不能证明目标 BM 不存在或广告账户不可用。[传输实现](../extension/graph-transport.mjs) · [Meta 错误处理](https://developers.facebook.com/docs/graph-api/guides/error-handling/)

## 存储键

下表中 `<scope>` 展开为 `<mode>.<accountId>.<bmId>`，`<kind>` 为 `share` 或 `assign`。同一 Chrome 配置中不同身份互相隔离。发现其他身份有暂停记录时只提示；当前身份仍可新建批次。两个独立 Chrome 配置各自保存本地状态。

A、B 各自使用独立 Chrome 用户配置。同一配置的常规窗口与无痕窗口会共享 `chrome.storage.local`，也就共享当前连接设置。[Chrome 无痕模式与扩展存储](https://developer.chrome.com/docs/extensions/reference/manifest/incognito)

| 实际键名 | 存储位置及内容 |
| --- | --- |
| `pixel.workbench.environment.v1` | `chrome.storage.local`，`{mode,identity,scenario}`。模式为 `live` 或 `fixture`，后两项用于样本选择。 |
| `pixel.workbench.graph.v1` | `chrome.storage.local`，本 Chrome 配置的公开 Graph 连接。具体字段见下节。 |
| `pixel.batch.v1.<scope>.<kind>.<batchId>` | `chrome.storage.local`，每个已确认批次一条记录，含 `id,kind,status,items,nextAt,reason`。扩展页 localStorage 存有同步恢复记录。 |
| `pixel.batch.v1.<scope>.<kind>.ids` | `chrome.storage.local`，字符串数组，列出同范围内持久化的批次 ID。 |
| `pixel.platform-wait.v1.<scope>.<kind>` | `chrome.storage.local` 及扩展页同步记录。该操作队列的暂停原因和最早恢复时间。 |
| `pixel.source-restriction.v1.<scope>.share` | `chrome.storage.local` 及扩展页同步记录。该来源的分享限制，须重新核实。 |
| `pixel.session-stop.v1.<scope>.wait`、`.verification`、`.last` | 扩展页 localStorage。分别为按期限等待、待重新核验的原因，以及跨标签页同步的最近暂停事件。 |
| `pixel.accept.v1.<scope>.<agreementId>` | 扩展页 localStorage。接受记录、原协议范围、回执和各像素核验结果。 |
| `pixel.workbench.view.<scope>` | 扩展页 localStorage。上次打开的工作台入口。 |
| `pixel.fixture.share.v1.<pixelId>`、`pixel.fixture.accept.v1.<agreementId>`、`pixel.fixture.assignment.v1.<bmId>.<pixelId>.<adAccountId>`、`pixel.fixture.permission.visible.30002` | 扩展页 localStorage。仅用于本地样本的分享、接受、分配及延迟显示权限。 |

### 运行时连接

在当前扩展的受信任上下文配置 `chrome.storage.local` 的 `pixel.workbench.graph.v1`，值为一个结构化对象。两个 Chrome 配置分别设置。切到真实模式后点击「重新核验」。成功时确认页面显示预期 FB 账号和 BM，再进入业务工作台。[身份核验](../extension/session.mjs)

联调前准备有对应应用权限的官方令牌。Meta 的分享指南对 A 端分享指定资产所属业务的系统用户授权，对 B 端接受指定接收方管理员授权。本版还要求该主体能通过 `/me` 和 `/me/businesses` 核实配置的账号及 BM；仅有令牌、或某个 BM 出现在本地配置中，仍不足以通过核验。各类令牌在团队测试资产上的可用范围由 01–03 记录。[Meta 像素分享指南](https://developers.facebook.com/docs/business-management-apis/business-asset-management/guides/business-pixel-sharing/)

| 字段 | 格式和用途 |
| --- | --- |
| `graphBaseUrl` | 公开 Graph HTTPS 主机与显式版本。示例 `https://graph.facebook.com/v24.0`。使用与随包操作契约匹配的版本。 |
| `accessToken` | 团队正式授权流程得到的当前身份 bearer 字符串。由传输层加入 Authorization 请求头，交接和测试资料只记录脱敏业务证据。 |
| `accountId`、`bmId` | 两个数字字符串。`accountId` 指当前 FB 操作账号，不是广告账户 ID。连接核对 `/me` 身份和 `/me/businesses` 的 BM 归属范围。 |
| `role` | `A` 或 `B`，缺省值为 `A`。B 端需显式设置 `B`。此字段决定工作台角色，实际权限以服务端返回和资产核验结果为准。 |
| `graphqlUrl`、`fbDtsg` | 保留字段，可省略或留空。填写网页私有端点或网页会话凭证会使此连接无效。 |

在扩展的受信任页面调用以下配置接口。`setGraphConnection(settings, options?)` 先校验字段并将存储访问限制到受信任的扩展上下文，再保存连接。`getGraphConnectionInfo(options?)` 返回地址、账号、BM 和角色。`clearGraphConnection(options?)` 删除连接并返回 `Promise<void>`。前两项异步返回 `Result<{graphBaseUrl,accountId,bmId,role}>`，测试可用 `options.storageArea` 注入存储。示例中的授权来自团队的 OAuth 流程。本地 Chrome 存储会持久保存令牌至清除或替换，令牌不进入回执、批次或交接记录。[运行时配置](../extension/runtime-config.mjs)

```js
import { setGraphConnection } from './runtime-config.mjs'

const configured = await setGraphConnection({
  graphBaseUrl: 'https://graph.facebook.com/v24.0',
  accessToken, accountId, bmId, role
})
if (!configured.ok) throw new Error(configured.message)
```

## 文件与入口索引

### 扩展

下表相对 `extension/`。四个功能的视图默认导出 `{id,label,roles,mount}`。每个 `*-fixtures.mjs` 的入口是 `fixtureHandlers`，同目录 `*.contracts.json` 登记其操作名。

| 文件 | 入口及职责 |
| --- | --- |
| `manifest.json`、`icons/{16,32,48,128}.png` | MV3 声明、图标、权限和后台入口。 |
| `background.mjs`、`open-workbench.mjs` | `chrome.action.onClicked` 调用 `createWorkbenchLauncher(chrome)` 返回的启动函数；查找现有工作台，防止重复打开。 |
| `workbench.html`、`workbench.mjs`、`shell.css` | 标签页容器和主导航。`start()`、`loadFeatures()`、`verify()`、`navigate()` 负责装配、核验、取消及挂载视图。 |
| `environment.mjs`、`session.mjs` | `createEnvironment()` 创建适配器工厂并装入配置；`WorkbenchSession.verify()` 产生受身份及暂停状态约束的适配器。 |
| `contract-adapter.mjs`、`contract-fields.mjs`、`graph-transport.mjs` | `ContractTransportAdapter` 与 `requiredContracts()` 验证操作声明，`validFields()/mapFields()` 投影字段，`createGraphTransport()` 执行公开 Graph 请求。 |
| `runtime-config.mjs`、`public-graph.mjs` | `setGraphConnection()/getGraphConnectionInfo()/clearGraphConnection()` 管理本机连接。`createRuntimeTransport()` 核实身份并按连接分派操作，`loadPreferences()` 迁移环境偏好。公开关系的读取走 `readPublicRelation()`，写回执由 `publicAcknowledgment()` 解析，`validatePublicInput()` 检查角色与范围。 |
| `config/live-reads.json`、`config/live-writes.json`、`config/authorization.json`、`config/fixture.json` | 真实读写声明、真实授权入口、样本身份/场景。各配置独立加载。映射写法见 [CONTRACTS.md](../extension/CONTRACTS.md)。 |
| [`meta-session-transport.mjs`](../extension/meta-session-transport.mjs) | `createMetaSessionTransport()`、`buildBizGraphqlRequest()`；Browser Session 真实通道传输与 BizKit GraphQL/HTML 数据集读写归约（见 [ADR-0004](adr/0004-browser-session-transport.md) · [ADR-0005](adr/0005-browser-session-bizkit-dataset-semantics.md)）。 |
| [`session-provider.mjs`](../extension/session-provider.mjs) | `createSessionProvider()`、`extractWebTokens()/extractDtsgTokens()/extractEaabToken()/extractEaagToken()/computeJazoest()/detectAuthPageIssue()`；按 `c_user` 与 BM 隔离的纯内存会话凭证提取、缓存失效与登录/风控页检测。 |
| [`net-rules.mjs`](../extension/net-rules.mjs) | `buildMetaNetRules()`、`registerMetaNetRules()`、`ensureMetaNetRules()`；为四个 Meta 域幂等注册仅作用于扩展 `xmlhttprequest` 的 `declarativeNetRequest` 动态请求头规则（见 [ADR-0004](adr/0004-browser-session-transport.md)）。 |
| [`session-diagnostics.mjs`](../extension/session-diagnostics.mjs) | `recordDiagnostic()`、`getDiagnosticEvents()`、`clearDiagnostics()`、`logLiveWarning()`、`buildSanitizedDiagnosticsSummary()`；纯内存白名单脱敏诊断环形缓存与摘要构建，零凭证落盘。 |
| [`config/session-contracts.json`](../extension/config/session-contracts.json) | Browser Session 通道外置读写契约（`version: 1`）与已验活 BizKit GraphQL `docId` / 固定常量清单（见 [ADR-0004](adr/0004-browser-session-transport.md) · [ADR-0005](adr/0005-browser-session-bizkit-dataset-semantics.md)）。 |
| `batch-queue.mjs`、`batch-persistence.mjs` | `openBatchQueue()` 提供 `ready/start/snapshot/subscribe/pause/resume/abandon/refresh/correctTarget/close` 等操作。按身份与队列类型协调标签页所有权。`createBatchPersistence()` 恢复旧记录并串行写回 Chrome 存储。 |
| `features/registry.json` | 列出随包加载的功能模块和配套测试契约。 |
| `features/asset-lookup.mjs`、`asset-list.mjs`、`asset-lookup-fixtures.mjs`、`asset-lookup.contracts.json`（同目录） | `mount()` 提供查找表单；`readAssetList()` 负责四类列表的分页、范围、稳定 ID 与完整性。样本模块提供脱敏资产及分页响应。 |
| `features/share.mjs`、`share-workbench.mjs`、`share-fixtures.mjs`、`share.contracts.json`（同目录） | `mount()` 构建 A 端抽屉；`openShareWorkbench()` 负责选择、预查、防重、提交、回查与修正目标。 |
| `features/accept.mjs`、`accept-workbench.mjs`、`accept-fixtures.mjs`、`accept.contracts.json`（同目录） | `mount()` 展示整份协议及进度；`openAcceptWorkbench()` 提供 `list/inspect/arm/confirm/refresh`，在接受前核实清单。 |
| `features/assign.mjs`、`assign-workbench.mjs`、`assign-fixtures.mjs`、`assign.contracts.json`（同目录） | `mount()` 管理双边多选与预览；`openAssignWorkbench()` 组合像素和账户，逐项核验及分配。 |
| `features/receiver-permissions.mjs` | `readReceiverPermissions()`，B 端接受与分配共用的权限判定。 |
| `ui/controls.js`、`ui/batch-progress.mjs`、`ui/flows.css` | `el()/openDrawer()` 构建界面与抽屉；`renderBatchProgress()` 绑定队列进度、手动继续和核验。 |
| `labs/queue.html`、`labs/queue.mjs`、`labs/queue.css` | 离线队列宿主；`reopen()` 按所选身份重建队列，供第 06 票浏览器演练。 |

### 测试、验收及原型资料

以下测试文件位于 `tests/`，均由 Node 内置 `node:test` 发现，入口为各文件的顶层 `test(...)`。

| 测试文件（省略共同后缀 `.test.mjs`） | 覆盖范围 |
| --- | --- |
| `unpacked`、`launcher`、`workbench` | 加载包内资源、图标启动与聚焦、会话切换、配置装配与降级。 |
| `transport`、`contract-shapes` | 真实与测试模式隔离、配置校验、授权传输、响应映射与错误归类。 |
| `public-graph`、`runtime-connection`、`batch-persistence` | 五条公开路径的读写与回执，运行时授权及身份绑定，批次在 Chrome 存储中的恢复与迁移。 |
| `identity-key`、`session-gate`、`session-queue`、`batch-queue` | 数字身份隔离、并发保护、平台暂停跨页面传播、恢复、放弃及等待间隔。 |
| `asset-list`、`asset-lookup-fixtures`、`asset-lookup-view` | 四类列表、游标、ID 筛选、样本及列表显示。 |
| `share-workbench`、`share-fixtures`、`share-view` | A 端状态机、测试服务、分享抽屉与进度。 |
| `accept-workbench`、`accept-fixtures`、`accept-view` | 协议快照、接受与逐像素回查、样本及 B 端交互。 |
| `assign-workbench`、`assign-fixtures`、`assign-view` | 双边多选、关联、账户级熔断、样本及界面。 |
| `drawer`、`pixel-lifecycle` | 抽屉行为和由分享、接收至账户分配的业务链。 |
| `meta-session-transport`、`session-provider`、`net-rules`、`session-binding` | Browser Session 通道传输与 BizKit 语义、内存凭证提取缓存、DNR 动态请求头及身份/通道切换绑定（见 [ADR-0004](adr/0004-browser-session-transport.md) · [ADR-0005](adr/0005-browser-session-bizkit-dataset-semantics.md)）。 |
| `session-diagnostics`、`check-gate`、`release-evidence` | 白名单脱敏诊断环形缓存与摘要、[`scripts/check.mjs`](../scripts/check.mjs) 静态门禁扫描，以及脱敏实证归档零凭证核验。 |

| 文件 | 入口与用途 |
| --- | --- |
| `qa/chrome-driver.mjs`、`qa/workbench-actions.mjs`、`qa/README.md` | `withWorkbench(directory,test)` 创建隔离的 Chrome 配置并加载扩展；`waitFor()` 等待可观察结果，`controls(page)` 操作界面。README 记录各票演练。六个脚本见下表。 |
| `.scratch/pixel-sharing/spec.md`、`ticket-breakdown.md` | 规格及按依赖排列的任务清单。 |
| `.scratch/pixel-sharing/issues/01-share-permissions.md`、`02-accept-agreement.md`、`03-account-assignment.md`（同目录） | 权限、协议、账户关联三张线上补证票。各自的「验收条件」和「Comments」是回填入口。 |
| 同目录 `04-mv3-workbench.md`、`06-batch-lifecycle.md`、`05-asset-lookup.md`、`07-share-workbench.md`、`08-accept-workbench.md`、`09-assign-workbench.md` | 按开发顺序保存工作台骨架、队列、查找、分享、接受、分配的验收条件。 |
| `.scratch/pixel-sharing/prototype-contract-report.md`、`prototype-observations.json`、`prototype-verification.md`、`prototype-write-contracts.json`（同目录） | 原型报告、按编号归档的脱敏观测、验证清单、公开文档候选及未核验写契约。线上正例使用独立证据编号。 |
| 同目录 `prototype-compare.mjs`、`prototype-timing.mjs` | CLI 的 `compare()` 从标准输入读取脱敏协议快照；`inspect()` 分析串行时序，可传文件、`-` 或不传参数运行内置演练。 |

## 回归命令

2026-11-27 收口验证使用 Node.js 24.22.3 和 Chrome 157.0.8103.80。230 项单元测试全部通过，无跳过。以下六组 Chrome 脚本全部退出码为 0。各组观测的工作台和扩展后台外部 HTTP(S) 请求与脚本错误均为 0。

在仓库根目录使用 Node.js 24 和本机 Chrome。所有脚本仅依赖 Node 标准库。Windows 默认读取 Program Files 中的 Chrome；其他位置用 PowerShell 的 `$env:CHROME_PATH` 指定浏览器可执行文件的完整路径。每个 Chrome 脚本的可选首个命令行参数都是扩展目录，默认取本仓库的 `extension/`。

| 验收 | PowerShell 命令 | 成功观测 |
| --- | --- | --- |
| 全量单元回归 | `node --test "tests/*.test.mjs"` | 退出码 0、fail 0；统计行给出本次实际项数。 |
| 04 工作台 | `node qa/chrome-smoke.mjs` | Chrome 加载 MV3、图标打开或聚焦、测试身份与真实模式门禁。 |
| 06 队列 | `node qa/chrome-queue.mjs` | 关闭重开、跨宿主所有权、暂停恢复和目标修正。 |
| 05 查找 | `node qa/chrome-lookup.mjs` | A/B 身份各自按像素及账户编号筛选。 |
| 07 分享 | `node qa/chrome-share.mjs` | 预查、防重、关闭暂停、重开继续与回查。 |
| 08 接受 | `node qa/chrome-accept.mjs` | 禁用混合协议、整份核对、权限回查及历史进度。 |
| 09 分配 | `node qa/chrome-assign.mjs` | 独立分配、跨标签平台暂停、同账户熔断和关联回查。 |

Chrome 驱动在临时配置中运行，阻断外网，检查工作台及后台所观察到的 HTTP(S) 请求和脚本错误。真实测试资产的 01–03 回执与回查仍需另行归档。[Chrome 验收说明](../qa/README.md) · [原型证据边界](adr/0001-observation-and-replay.md)
