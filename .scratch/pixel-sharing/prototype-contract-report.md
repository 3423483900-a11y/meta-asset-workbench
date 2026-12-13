# 像素分享与广告账户分配：原型接口契约

2026-11-27（上海时间）。**已验证的主线是网页内的局部读取。** 同一 P1 在 A 的来源列表命中，在 B 的本次编号搜索为空。C1 的详情和关系查询也给出了可复核的空结果。三类业务提交均为 0。独立扩展标签页的受支持授权读取、两个独立 FB 账号、完整共享协议、正向投放权限和分配成功回查均待验证。

网页证据来自 Chrome 配置「fb蓝标」的「codex测试」标签组。A 是分享方 BM，B 是接收方 BM，P1、C1 是界面显示的像素和广告账户编号。OBJ1、C1_OBJ 是各自详情中的内部对象 ID。静态证据来自本机 fbspider 3.4 发行包。本文用“观察”表示实际界面或响应，用“静态”表示包内存在相应代码。未取证的字段、方法和平台错误码均记为未知。[脱敏观测](prototype-observations.json) · [验证清单](prototype-verification.md) · [状态定义](../../GLOSSARY.md)

## 一、鉴权与请求基座

| 运行位置 | 已核实 | 可支持的结论 |
| --- | --- | --- |
| 已登录 Meta 网页 | 在 `business.facebook.com` 的原生界面，B 搜索 P1 及读取 C1 的像素关联均观测到 `POST /api/graphql/` 和 HTTP 200。B 的可见 BM 范围中能按 `scope_id`、`scope_name` 对上目标 B。 | 网页可在此登录上下文读取相应范围。两张页处于同一 Chrome 配置，双账号隔离未知。B-JSON-02/05/06 |
| 厂商工作台 | 弹窗的「进入 fbspider 后台」指向厂商前端。清单向 `https://fbspider.com/*` 注入桥接脚本；实际 `/#/pixel/index` 显示 3 条，均未匹配 P1。 | 厂商界面与本地后台消息处理是两层。目标 P1 在此工作台的网络样本未知。FS-UI-01。[弹窗](<D:/工具/fbspider-3.4/popup.html:42>) · [厂商域桥接](<D:/工具/fbspider-3.4/manifest.json:81>) |
| 扩展后台 | Manifest V3 注册本地 service worker，并声明对 Facebook、fbcdn 和厂商站点的主机权限。包中含动态请求规则的维护代码。FS-SRC-01 静态清点到安装或启动时同步的 12 条动态规则，其中 11 条修改请求头、1 条放行，静态规则集为 0。涉及的来源头包括 `Origin` 和 `Referer`。这些规则在本次浏览器中是否生效、目标业务是否依赖这些规则均未知。 | 主机权限、动态规则、网页登录态及 Meta 业务授权各有独立作用。这套扩展的运行环境不能证明原生来源下独立标签页获准访问。 [主机权限和后台](<D:/工具/fbspider-3.4/manifest.json:27>) · [后台源码](<D:/工具/fbspider-3.4/background.js:1>) |
| 本地只读关系方法 | 可追到 `adsmanager-graph.facebook.com` 的 v16.0 Graph 风格读取。它与网页的 `/api/graphql/`、厂商的 `api.fbspider.com` 是不同主机或接口。 | 当前公开授权是否支持同样的读取、版本是否仍可用均未知。独立标签页在无 Meta 后台页、保留浏览器原生来源、分别有/无有效授权的两组结果均未知。[ADR-0001](../../docs/adr/0001-observation-and-replay.md) |

插件所需操作身份是 **当前 FB 账号 ID + 当前 BM ID**。切换脚本有识别两种 ID 的代码。B-JSON-02 验证已登录网页所列范围包含 B。源码声明 `cookies` 权限，并向部分 Ads Manager 和账单页面注入内容脚本。清单的五个主机模式已逐项记入 FS-SRC-01。独立页能否取到当前身份、`fb_dtsg` 或登录授权，其有效期、刷新时机以及通用表单字段的必填性均未实测。两张网页处于同一 Chrome 配置，跨账号恢复隔离也未验证。[BM 切换脚本](<D:/工具/fbspider-3.4/content/content-switcher.js:1>) · [主机与注入范围](<D:/工具/fbspider-3.4/manifest.json:27>)

## 二、接口契约明细

本次在 A 的三份伙伴读取和 B 的四份账户关联读取中核实了两组友好名及数值操作标识。表单中的业务变量来自 DevTools Payload。字段是否必填仍待验证。操作标识仅记录为本次网页构建的取证元数据。

| 验证项 / 用途 | Endpoint、Method、操作标识 | 输入 / 范围 | 已观察的响应路径与结论 |
| --- | --- | --- | --- |
| 1. 独立扩展标签页鉴权与跨域通信 | 独立页的端点、方法、friendly_name、doc_id 均未知。B-JSON-02 是已登录网页对照。 | 独立页授权有效、缺失或失效两种环境均未验证。 | B-JSON-02 的 `$.data.viewer.meta_business_scoping.business_scopes.edges[*].node.scope_id`、同节点 `scope_name` 匹配 B。独立页当前 FB 账号及当前 BM 的回包路径未知。 |
| 2. A 预查外部目标 BM，区分错误 | A-JSON-05 按目标 B 编号查询现有伙伴。三份请求均为 `BizKitAssetAssignedPartnersListPaginationQuery`，`doc_id=29190398123920880`。待处理分组的请求头确认为 `POST https://business.facebook.com/api/graphql/`，HTTP 200。 | 三份共用 `assetID=id=OBJ1`、`businessID=A`、`searchTerm=B 的数字编号`、`count=10`、`cursor=null`、`surface=BIZKIT_SETTINGS`。两份 `includePendingRequestsOnly=false`，`assetPermissionAccessType` 分别为 `FULL_CONTROL`、`PARTIAL_ACCESS`。第三份为 `true`、`null`。 | 三份 `$.data.node.partner_agencies` 均返回 `count=0`、`edges=[]`、`page_info.has_next_page=false`、`end_cursor=null`。另见清除筛选后的 A-JSON-04，根 `$.data.node.id=OBJ1`，一份 `partner_agencies.count=1`。令 E 为 `$.data.node.partner_agencies.edges[*].node`，`E.id` 与 `E.asset_assigned_permissions.agency_business.id` 都指向同一非 B 伙伴，两个名称也相符。另外两份返回空。B 自身页面证实该 BM 存在，A 的伙伴搜索无法用于判定任意外部 BM 是否存在。 |
| 3. A 核验像素权限、提交分享 | A-JSON-03 随 A 搜索 P1 出现 GraphQL 响应，主机、方法、标识、请求体未核。B-JSON-05 为 `POST https://business.facebook.com/api/graphql/`，HTTP 200。分享写操作契约未知。 | 两端均以 P1 的界面编号搜索。A 详情所有者为 A。A 的「指定合作伙伴」按钮禁用，提示新业务账户需遵守政策数周。 | A-JSON-03 的 `$.data.node.connected_objects.edges[*].node.business_object_relationship_to_business=OWNER`、同节点 `assetType=EVENTS_DATASET_NEW`；A-JSON-02 的 `$.data.asset.id=OBJ1`、`assignedUsers.count=1`。B-JSON-05 的 `$.data.node.id=B`、`$.data.node.connected_objects.edges=[]`，顶层没有 `errors`。A-JSON-04 的 `E.asset_assigned_permissions.__typename=BusinessAssetPartnerAssignedPermissionsPendingPartner`，`E.asset_assigned_permissions.assigned_permission_tasks_summary.with_access_type_prefix=完全访问权限`，两者仅描述该非 B 伙伴。目标 B 的真实权限、固定权限字段、是否已发起分享均未获正例。A-UI-01/02/04/05、B-UI-05 |
| 4. 待接受协议识别、资产类型和列表分页 | 共享协议列表及详情端点、方法、标识、变量和响应结构均未知。申请页与伙伴页各自仅核实其页面范围。 | A、B 分别打开「申请／需要审核」。P1 详情和搜索均有资产类型，但无协议 ID、分享方字段或协议资产行。 | A-JSON-01、B-JSON-03 的 `$.data.business.pendingRequests.count=0`。B-JSON-01 的 `$.data.business.owned_objects.count_up_to=0` 表示该返回的自有对象计数。任一结果都不足以识别目标协议、确定协议内资产类型或证明清单完整。四类列表见下表。 |
| 5. 协议防篡改比对、接受及双端回查 | 预览整份协议、确认前重读、接受写入和接受后回查的线上契约均未知。 | 需要两次同一协议的全量、未过滤清单，及接受后 B 端每个像素的实际权限。 | 协议状态、资产 ID 与类型的协议内路径、已接受回执及 A/B 双端回查路径未知。现有离线比对器可表达同数量换 ID 的差异；真实协议字段映射待定。[离线比对器](prototype-compare.mjs) |
| 6. B 广告账户分配与关联回查 | B-JSON-04 为 `/api/graphql/`、HTTP 200，HTTP 方法及标识未核。B-JSON-06 的 PIXEL 类别在 Headers 确认为 `POST https://business.facebook.com/api/graphql/`、HTTP 200；friendly_name 为 `BizKitSettingsAssetToAssetConnectionListContainerQuery`，doc_id 为 `28567553616195545`，仅作该版网页的只读观察值。分配写操作的标识和契约未知。 | B-JSON-04 按 C1 界面编号搜索，7 行变 1 行。B-JSON-06 的四份变量均见 `businessID=B`、`fromAssetID=C1_OBJ`、`searchTerm=null`，各自的 `toAssetType` 为 `PIXEL`、`EVENTS_DATASET_NEW`、`INSTAGRAM_ACCOUNT_V2`、`BUSINESS_RESOURCE_GROUP`。各变量是否必填未知。 | B-JSON-04 的 `$.data.node.id=B`。以 F 表示 `$.data.node.connected_objects.edges[*]`，`F.node.__typename=AdAccount`、`F.node.assetType=AD_ACCOUNT`、`F.node.business_object_relationship_to_business=AGENCY`；`F.nameColumn.legacy_account_id` 与 `F.nameColumn.bizkit_settings_render_strategy_no_business_id.business_object.business_object_ui_id` 均匹配 C1。B-JSON-06 的 `$.data.fromAsset` 下 `__typename=AdAccount`、`assetType=AD_ACCOUNT`、`assetName` 与 C1 详情一致，`id` 和 `assetID` 均为 C1_OBJ。像素及数据集关系 `$.data.fromAsset.connectedAssets.edges=[]`，其 `page_info.has_next_page=false`、`end_cursor=null`，顶层没有 `errors`。B-UI-06 显示「未绑定任何资产」。仅确认 C1 当前可见范围的空关系。 |

### 四类列表的分页与按 ID 查找

| 列表 | 首页、次页、末页证据 | 可见游标与按 ID 查询范围 | 可验收的范围 |
| --- | --- | --- | --- |
| P02 当前 BM 的像素 | B 按 P1 查询得到空的当前页，`$.data.node.connected_objects.page_info.has_next_page=false`、`end_cursor=null`；A 对同编号命中一行。次页及未筛选全列表末页未知。 | B 空结果对应一次新增请求；A 有命中。跨页精确查找及不可见与不存在的区分未知。A-JSON-03、B-JSON-05 | 仅验收这两个筛选结果。 |
| P03 待接收协议 | 三种页均未知。申请页只有计数。A-JSON-01、B-JSON-03 | 协议游标、协议 ID 定位、按分享方 BM ID／所含像素 ID 的筛选范围均未知。 | 待取得真实待接收协议。 |
| P04 单份协议的所有资产 | 三种页均未知。伙伴行与资产详情均未提供协议资产页。 | 游标、类型、稳定资产 ID、整份清单的末页证据均未知。 | 缺任一页、类型或 ID 时禁用插件内接受。 |
| P05 当前 BM 的广告账户 | C1 的编号搜索得到单行末页，`$.data.node.connected_objects.page_info.has_next_page=false`，同处 `end_cursor` 为非空字符串。未筛选列表次页及末页未知。B-UI-03/04、B-JSON-04 | 7 行变 1 行，伴随一个新增响应；两条界面编号字段匹配。没有已知只在第二页出现的账户样本。 | 可验收这次编号命中；全量、跨页定位、不可见与未加载的区分仍未知。 |

### 发行包中的读取实现

以下均为发行包的静态证据，汇总见 FS-SRC-02。各 JS 文件都压成一行，可按表中函数或键名定位。[页面桥接](<D:/工具/fbspider-3.4/content/content-main.js:1>) · [后台处理](<D:/工具/fbspider-3.4/background.js:1>)

| 源码定位 | 实际行为 | 证据边界 |
| --- | --- | --- |
| `getBmuserList` / `getBmInfoList` | 默认 GET 读取 Ads Manager Graph 风格主机上的 v16.0 BM 列表，解析 `data.data`；请求 BM 的 `id,name,partner_relationships,permitted_roles,sharing_eligibility_status` 等。BM 请求上限 700。列表处理逐 BM 补充 `bmtype`、`isRestricted`。 | 此处 `Promise.all` 用于获取本地上下文。BM 角色只说明 BM 的字段，不能推导指定像素的所需投放权限。 |
| `getaduserList` | GET 当前可见 BM、逐 BM GET `owned_ad_accounts` 和 `client_ad_accounts`、GET 广告账户 ID 清单；这些列表配置上限均为 5000。账户详情按 50 个一组，外层 POST、每个子读取 GET，逐组等待。请求字段含 `account_id,name,account_status,owner_business`。 | 合并时两种关系都写入 BM ID，按 `account_id` 匹配更新结果的 `business.id`，可能覆盖多 BM 匹配；这条路径未见跟随游标。请求字段尚未在该工作台取得目标资产回包。 |
| `businesspixelUrl` / `getPixelListBatch` | 像素列表配置请求最多 100 个 BM，每个 BM 只取一个 `owned_pixels`，字段有 `id,name,status`。两个配置键在后台仅见定义。 | 未证实本地已调用该配置，也未证实工作台能枚举共享像素或完整页。FS-UI-01 中的 3 条记录与 P1 均未匹配。 |
| `getPixelUser(pixelId,bm)` | 桥接脚本将指定像素和 BM 送入本地处理器。对同一像素按 BM 限定，依次默认 GET 读取 `assigned_users`、`assigned_partners`、`permissible_ad_accounts`。每种上限 100，子字段均为 `account_id,name`。依次等待后，把三份原始 JSON 放入 `data` 数组。 | 三条读取没有并发或游标循环，未逐项检查 HTTP 或 JSON 的业务错误，外层 `success=true` 不足以验收业务结果。公开授权的可用性与目标像素的真实响应结构未知。 |
| `SharePixel` / `SharePixelUrl` | 页面桥接可发出同名消息，后台只有分享 URL 配置，未找到同名处理分支。可定位的另外三个本地处理器负责移除账户、合作伙伴或人员。 | 新增分享、新增分配、协议列表／详情／接受的完整本地链均未证实。 |

### 工作台消息去向与本地发行包复核

在 3.4 发行包中可以确认 `SharePixel` 的第一跳。注入工作台的 `content/content-main.js` 接收对应的页面消息，经扩展运行时转给本地扩展，再将回调结果交还页面。这个分支本身没有直接发 HTTP 请求。`background.js` 中 `SharePixelUrl` 只出现一次，全文未找到除此以外的同名消息字面量。现有证据无法确定哪个后台分支接收了消息、是否另有远端调用，或由谁向 Meta 提交。工作台刷新产生的列表读取也不能证明分享的去向。证据为 FS-SRC-03。[工作台桥接脚本](<D:/工具/fbspider-3.4/content/content-main.js:1>) · [后台源码](<D:/工具/fbspider-3.4/background.js:1>)

以下两项是后台源码中可直接核对的厂商站点常量。安装包还包含 `businesspixelUrl`、`getPixelListBatch`、`getBmuserListUrl`、`businessAdaccountUrl`、`SharePixelUrl` 和 `removePixelUrl` 等名称。常量存在与操作成功分别取证。当前没有使用这些常量产生的 P1 分享回执。

2026-11-27 补记。操作员报告在 fbspider 3.4 另发现通用请求转发分支、伙伴授权与邀请接受的分类项，以及广告账户分配的地址模板。这为首跳之后的去向提供了源码线索。尚无此次 Dsa012 向 Ew011 分享 P1 的业务回执，也无证据将上述分类项与这份像素协议对应。原型配置另列出 Meta 公开文档描述的三项候选操作；线上证据编号仍待填写。[候选契约](prototype-write-contracts.json) · [Meta 像素分享指南](https://developers.facebook.com/docs/business-management-apis/business-asset-management/guides/business-pixel-sharing/)

```js
siteOrigin:"https://fbspider.com"
apiOrigin:"https://api.fbspider.com"
```

| 复核对象 | 3.4 安装包证据 |
| --- | --- |
| 动态规则 | 清单没有静态规则集，后台在安装与启动时同步 12 条动态规则。11 条修改请求头，1 条放行。规则作用到的请求取决于发起方和资源类型。当前没有运行时因果证据能把某次业务成功归因于来源头修改。 |
| 读方法的授权依赖 | 安装包声明了 Cookie 权限，在部分已登录的 Meta 页面加载内容脚本，部分后台资产读取依赖网页会话授权。没有本工作台针对 P1 的授权有效期、刷新或服务端接受性样本。 |
| 原文件版本 | `background.js` SHA-256 为 `C19FE914271D661749559B56F9BCE7653962DD667CC7EC7379DA9B1560CF024D`。`content/content-main.js` SHA-256 为 `6BB42EA6EC9CD9CFF93AF877ED5CE18669821C9ED6EBCA050B57756783570D67`。两文件均为单行压缩源码。 |

本轮在「fb蓝标」窗口确认「codex测试」组里仍有「fbspider | 像素管理」标签。切换时，Windows 浏览器工具因无法可靠确认当前 URL 而终止控制。未点击工作台刷新或同步，未取得新的工作台 Network 样本，最后可归属的界面观察仍是 FS-UI-01。报告保留消息流向与来源依赖的审计结论，未收录可直接复用的会话令牌提取程序、来源头改写规则或私有写入和移除模板。

## 三、状态机与错误映射

| 观察或后续核验条件 | 业务状态 / 动作 | 当前证据 |
| --- | --- | --- |
| A 能看到自有 P1，在其伙伴列表搜索 B 无命中。另一个待处理伙伴显示「完全访问权限」。B 搜索 P1 为空。 | 本次没有分享提交，也没有可回查的历史提交。仅在回查已发项且 A 的可见证据不足时，规格才要求显示「A 端暂无法核验」和核验时间。若后续只证实 B 可见 P1，则可标为「权限待核验」。 | 不能据此标记「已具备权限」「待 B 接受」或「已完成」。默认投放权限以及缺少哪项的字段均未知。 |
| 查到目标 B 的待接受协议，而且整份协议资产中核实含 P1 | 才可记「待 B 接受」。确认前重新获取未过滤的全部页，对协议 ID、每项资产类型和稳定像素 ID 集合逐项比对。数量相等也检查替换。 | 未获取对应协议。若清单有变化，重新确认；混合或未知类型转 Meta 后台，缺 ID 或不完整时禁用接受。 |
| 已确认整份协议接受，之后逐像素回查 B 的权限 | 尚不能证明权限齐全时记「已接受，待验证」；所有所需投放权限均已核实后才记「分享完成」。 | 接受、权限齐全、明细缺项及 A/B 双端不同可见性均无线上正例。 |
| C1 的像素和数据集连接皆为空；详情有「广告账户受限，无法投放广告」提示 | 记录现有可见关系为空及账户提示。只有在后续响应中核实指定 P1 与指定 C1 已关联，才可记「已关联」。 | 现有读证据不足以确认账户分配是否可提交。写前已关联、写后新增关联、可投入投放三个结果各自未知。 |
| 分享按钮处于禁用状态，提示需遵守政策数周 | 标记 A 端当前 UI 受限。外部目标 BM 查无结果、无权预查、请求失败分别保留；仅平台明确指出目标 BM 不存在时才提示一次、停止向该目标提交。 | 没有发出失败写入，解锁日期、平台错误码、子码及目标 BM 不存在的回包路径均未知。 |
| 已发出而结果无法确认；组合失败；账户级不可用；登录失效、限流或安全验证 | 已发结果不明记「结果待核验」，重试前回查。明确单个组合失败只影响该项；明确账户级错误跳过该账户余下未发项；全局错误暂停整批，保留进度。 | 按规格给出预期处置。HTTP 200、列表空、界面受限提示均未产生经验证的写入错误类别或码值。 |

对既有比对器使用明确标注的两页合成摘录做了 4 次离线检查。相同像素集合通过，第二页等量替换一个像素时提示重新确认；混合资产类型、页序未经确认两例均禁用接受。既有时序检查器的 7 个合成案例也都得到预期结果。两组结果只验证本地业务判定。[协议比对](prototype-compare.mjs) · [时序检查](prototype-timing.mjs)

| 错误情形 | 真实样本与码值 | 对当前样本可采取的判定 |
| --- | --- | --- |
| 查询不到对应的像素 ID | B-JSON-05 为 HTTP 200、空列表且无顶层 `errors`，相同 P1 在 A 可见。平台明确查无像素的 `code`／`error_subcode` 未知。 | 仅记录 B 本次搜索无结果。 |
| 查询不到对应的 BM ID | 已知存在的 B 在 A-JSON-05 的三个伙伴分组均返回空。新 BM 策略仅有 A-UI-05 禁用提示。无效数字的写入未发生，两类错误码均未知。 | 两种现象都不触发“BM 不存在”的整批停止。 |
| 目标广告账户不可用／无权限 | C1 的界面提示受限，B-JSON-06 的关系读取成功。没有失败写入或账户级子码。 | 缺少对该账户剩余项执行熔断的回包证据。 |
| 单像素或单项失败 | 未捕获明确仅影响 P1 或 P1×C1 的错误结构。 | 单项跳过的线上映射待取证。 |
| 登录失效／平台限流／安全验证 | 三种情况都没有对应的失败样本或 HTTP／GraphQL 码。 | 规格要求暂停整批，线上识别条件未验证。 |

## 四、待决问题与验收

**规则一：跨端以界面资产编号核对。** 分享和分配使用 P1、C1 作业务核对键。A 页的 `$.data.asset.id` 和伙伴页根 `$.data.node.id` 是 OBJ1，不能直接代替 P1。C1 的列表已核实两个界面编号字段，详情里的 `id`、`assetID` 和关系读取的 `fromAssetID` 则使用 C1_OBJ。映射应保留业务编号及内部对象用途；新响应在完成对照前均不能凭同名 `id` 判同一资产。

**规则二：仅在 `has_next_page === true` 时续页。** `false` 结束当前查询与筛选范围，即使 `end_cursor` 非空，如 B-JSON-02/04。标志缺失、为真但游标缺失、相邻游标循环，或某页响应失败，均保留“完整性未知”。单个 ID 命中只证明该项可见。只有从未筛选首页连续读到明确末页、每项均可识别且异常已排除，才能宣称对应清单完整。

| 验收编号 | 当前状态 | 最小补证 |
| --- | --- | --- |
| P01 独立工作台 | 未测。静态包有来源处理规则，其对该业务的实际影响未知。 | 关闭所有 Meta 后台页，在浏览器原生来源下，分别用有效与失效／缺失的受支持授权执行最小只读身份核实。 |
| P02、P05 像素及广告账户列表 | 具体 ID 搜索有实测；跨页证据不足。 | 每类取得已知第二页对象，再观察首、次、末页及同编号查找。 |
| P03、P04 协议及其资产；P07 比对及接受 | 线上未测。 | 在授权环境中，先取得具备协议 ID、资产类型和稳定像素 ID 的整份未过滤清单，再观察确认前重读和两端可见结果。 |
| P06 外部 BM 与投放权限 | 预查与权限证据不足。A 的分享按钮受限。 | 对照可查外部 BM 和明确查无对象；在同一目标 BM 与像素上区分仅可见、缺项、权限齐全及待接受。 |
| P08 分配与回查 | C1 可见关系为空已观察；正向、提交、错误码未测。 | 取得已知有关联的账户与像素，对照两个界面编号；取得可操作账户的写前／写后关联证据和可归类的真实错误。 |
| P09 串行与恢复 | 本次无真实写入序列。现有检查器可用脱敏时序离线区分在途重叠、间隔及缺返回。 | 根据真实或离线标注的数据分别复核行为；验证最多一项在途、上项返回后等 2–5 秒、关闭后暂停及同账号同 BM 恢复。[时序检查器](prototype-timing.mjs) |

**阶段结论：按用户更新的条件交回主会话，进入 `/to-spec` 与 `/to-tickets`。** 三类写入正例转入后续取证。分享、接受和分配的端点、操作标识、必要变量、成功回执、写后状态与错误映射登记在外置 `unverified_write_contract` 中，未核字段为 `null`。此占位键来自本轮交接决定。ADR-0002 规定操作标识与业务规则分离，并限定线上配置的适用范围。A-JSON-05、B-JSON-06 的私有只读网页标识均为取证元数据。后续需在可正常操作的测试环境分别观察成功及失败回包。[写契约占位](prototype-write-contracts.json) · [ADR-0002](../../docs/adr/0002-operation-identifiers.md) · [ADR-0003](../../docs/adr/0003-serial-queue.md)

采集说明：补核 A 端请求时，浏览器曾把剪贴板中的任务说明填入伙伴筛选框。已清空并排除当次记录。A-JSON-05 的三份请求均逐份确认了 `searchTerm` 等于目标 B 的完整编号，结束后已恢复未筛选视图。

## 五、S3-01 只读证据补记（2026-11-28 归档）

本轮有两项新增证据。操作员提供了一张 BM_A 的界面截图，并报告了 BM_B 上一次读取被拒的结果。截图未显示采集时间。本轮没有取得原生网页的网络样本。以下四表中，「未知」表示缺少证据。四张表的核对顺序沿用本轮取证任务。

### 1. BM_B 收到的申请

| 字段 | 结果 |
| --- | --- |
| 观测编号 | `B-OP-01`（B 端操作员报告）；`A-UI-07`（A 端截图，仅供对照） |
| 页面动作 | 截图显示 BM_A 的「申请 → 需要审核」，当前路径为 `/latest/settings/requests`。BM_B 同一页签的界面状态与跳转路径均未知。 |
| Endpoint & Method | 原生网页读取的端点与方法未知。操作员另行报告既有 `received_requests` 读取返回 HTTP 200、业务错误码 10。 |
| `fb_api_req_friendly_name` / `doc_id` / `variables` 键结构 | 均未知 |
| 响应关键字段路径 | 协议列表、协议 ID、两端 BM 和状态的字段路径均未知。 |
| `page_info` 形态 | 未知 |
| 业务结论与边界 | BM_A 当前操作者的界面显示「No requests need review」。BM_B 本次读取被拒，不能据此认定 BM_B 列表为空、某个像素没有待接受协议，或已读到末页。 |

### 2. BM_B 单份协议的资产清单与状态

| 字段 | 结果 |
| --- | --- |
| 观测编号 | 无新增样本 |
| 页面动作 | 未取得 BM_B 可展开的协议样本；是否有待接受协议未知。 |
| Endpoint & Method | 未知 |
| `fb_api_req_friendly_name` / `doc_id` / `variables` 键结构 | 均未知 |
| 响应关键字段路径 | 协议根 ID、两端 BM、状态、资产类型、P1 与 OBJ1 的字段路径均未知。 |
| `page_info` 形态 | 未知 |
| 业务结论与边界 | 协议归属、是否仅含像素、资产清单完整性都待核验。 |

### 3. BM_B 的逐像素投放权限

| 字段 | 结果 |
| --- | --- |
| 观测编号 | 无新增样本 |
| 页面动作 | 未取得 BM_B 的像素列表或详情样本；资产是自有还是获分享，未知。 |
| Endpoint & Method | 列表与详情均未知 |
| `fb_api_req_friendly_name` / `doc_id` / `variables` 键结构 | 列表与详情均未知 |
| 响应关键字段路径 | 同时证明 BM_B、P1、「投放广告」及「查看和分析事件数据」的字段路径未知。 |
| `page_info` 形态 | 未知 |
| 业务结论与边界 | B 对 P1 的两项权限均待核验。只看见像素或当前人员的权限，不足以确认授权给 BM_B。 |

### 4. BM_A 的像素业务编号与详情对象编号

| 字段 | 结果 |
| --- | --- |
| 观测编号 | 本轮无新增列表样本。历史参照为 `A-JSON-03`。 |
| 页面动作 | `A-UI-07` 显示申请页；本轮未观测数据集列表刷新。 |
| Endpoint & Method | 本轮未知 |
| `fb_api_req_friendly_name` / `doc_id` / `variables` 键结构 | 本轮均未知 |
| 响应关键字段路径 | 本轮未取得能把同一节点中的 P1 与 OBJ1 关联起来的字段证据。 |
| `page_info` 形态 | 本轮未知 |
| 业务结论与边界 | 现有映射结论未更新。跨端核对使用 P1，OBJ1 仍限于已证实对应关系的详情读取。 |

本轮真实业务写入 0 次。归档只使用角色与资产别名；未记录会话凭证、真实账号标识、人员姓名、查询串或游标原值。

## 六、已发出的像素邀请与官方 Graph 接口核对（2026-11-28）

操作员确认本次授权方向为图一 → 图二。以下 `INV1.BM_A` 指图一的分享方，`INV1.BM_B` 指图二的接收方，`INV1.P1` 指图一详情中的像素业务编号。本组别名仅用于本次邀请。截图时间及平台回执编号待补。原图、真实编号和人员姓名均未归档。[结构化观测](prototype-observations.json)

| 补证票 | 当前证据 | 下一次只读核对 |
| --- | --- | --- |
| 01 跨 BM 分享 | 操作员确认已发邀请。图一显示选中资产的编号、所有者及人员级完全访问权限。图二有两条同名资产，其中一条标为「请求待处理」，另有不同资产显示一个伙伴。 | 在图二打开**带「请求待处理」的那一行**的 Details，对照图一核对业务编号与所有者。若详情未显示这些字段，记录缺项。按同一协议、两端 BM 与 P1 核准待接受清单后，才登记「待 B 接受」。 |
| 02 接受共享协议 | 截图未展示协议详情或接受回执。图二的标记只说明接收方界面有一条待处理候选。 | 由 B 端管理员在「申请 → 需要审核」只读展开详情，记录协议别名、两端 BM、状态及未筛选的资产清单。人员页所列权限属于人员。逐像素核验还须看到授予 B 的「投放广告」和「查看、分析事件数据」。 |
| 03 分配广告账户 | 本组无指定广告账户或 P1 × C1 关联记录。 | 只有已知目标 C1 且 B 有所需权限时，才在 B 端「已绑定的资产」核对该账户。限定为本轮只读观测。 |

### 官方端点与权限说明

| 用途 | 公开依据与本轮边界 |
| --- | --- |
| 对照图一、图二的资产 | 对确认为 AdsPixel 的对象，v24 SDK 声明节点字段 `id` 和 `owner_business`，以及业务自有像素和客户像素列表。可在受支持版本中只读比对同一业务编号和所有者。实际可见范围取决于身份和资产授权。[像素字段](https://github.com/facebook/facebook-python-business-sdk/blob/24.0.0/facebook_business/adobjects/adspixel.py#L25-L59) · [客户像素](https://github.com/facebook/facebook-python-business-sdk/blob/24.0.0/facebook_business/adobjects/business.py#L2105-L2123) · [自有像素](https://github.com/facebook/facebook-python-business-sdk/blob/24.0.0/facebook_business/adobjects/business.py#L3532-L3550) |
| 01 分享和伙伴读取 | 项目已登记 `POST /{pixelId}/agencies` 和 `GET /{pixelId}/agencies?fields=id`。公开指南区分直接共享、加入既有请求与新建协议。伙伴列表命中只证明可见关系。写入时申请的 `permitted_tasks` 和实际授予 B 的任务分别取证；伙伴列表未命中时，待接受协议仍未知。[分享指南](https://developers.facebook.com/docs/business-management-apis/business-asset-management/guides/business-pixel-sharing/) · [SDK 伙伴读写](https://github.com/facebook/facebook-python-business-sdk/blob/24.0.0/facebook_business/adobjects/adspixel.py#L231-L279) |
| 02 协议和权限 | 公开指南支持接收方管理员在官方 BM 查看待审请求，并列出对已知请求的 `POST /{requestId}`。所查像素指南未给出可独立枚举像素协议、核对完整资产清单及逐伙伴任务的整套读取契约。02 继续以 B 端界面取证。原先一次名为 `received_requests` 的读取返回业务错误码 10，只计为该次失败。[分享指南](https://developers.facebook.com/docs/business-management-apis/business-asset-management/guides/business-pixel-sharing/) · [SDK 人员读取](https://github.com/facebook/facebook-python-business-sdk/blob/24.0.0/facebook_business/adobjects/adspixel.py#L320-L339) |
| 03 关联 | `GET /{pixelId}/shared_accounts` 可按 `business` 核对可见账户。项目固定取 `account_id` 与 C1 比对。分配使用同一资源的 POST。指南写例与 v24 SDK 的账户参数名不同，部署版本需核准；一次人工确认只对应一次写入。[SDK 账户读写](https://github.com/facebook/facebook-python-business-sdk/blob/24.0.0/facebook_business/adobjects/adspixel.py#L574-L623) · [分享指南](https://developers.facebook.com/docs/business-management-apis/business-asset-management/guides/business-pixel-sharing/) |

**应用与资产授权。** 分享指南列出的应用权限为 `business_management`、`ads_management` 或 `ads_read`、`pages_read_engagement`、`pages_show_list`。指南沿用的应用访问等级现称 Marketing API Access Tier（Full access）。01 使用像素所有方有权操作该资产的系统用户。02 需要接收 BM 管理员的用户授权，指南列 `business_management` 或 `ads_management`。03 需要有权使用像素及目标账户的 BM 管理员授权，指南列 `business_management`、`ads_management` 或 `ads_read`。单个 GET 所需的最小充分权限须按身份和资产实测。广告投放与分析任务属于资产授权，单据中另行核对。[Meta 分享指南](https://developers.facebook.com/docs/business-management-apis/business-asset-management/guides/business-pixel-sharing/) · [Marketing API 权限等级更新](https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog)

**部署版本。** 通用 Graph v24.0 的版本表列至 2028-02-18；Marketing API 的产品更新日志列 v24.0 至 2026-11-10，v25.0 至 2027-02-23。本轮保留项目基线。后续获授权的只读验证可选仍受支持、应用已获准使用的版本，并记录请求版本与实际服务版本；缺少后者时标未知。新增配置说明位于操作表以外，没有启用新的线上调用。[Graph 生命周期](https://developers.facebook.com/docs/graph-api/changelog/versions/) · [Marketing API 生命周期](https://developers.facebook.com/documentation/ads-commerce/marketing-api/marketing-api-changelog)

**03 代码审查。** 在官方 Graph 适配器入口注入只读模拟响应。若账户列表的下一页链接明确标注另一 BM，当前实现仍使用该游标继续读取，随后把空末页归为「未关联」。实测共两次模拟读取。该类响应不能为分配提供写前证据。修复验收条件为在第一页发现 BM 冲突时返回读取失败、仅有一次模拟读取、业务状态保留「关联待核验」。[官方响应处理](../../extension/public-graph.mjs)

### INV1 接收方原生界面复核（2026-11-28）

`INV1-UI-03`。在唯一匹配的 Chrome 窗口内，配置按钮显示「fb蓝标」，当前 Meta Business Suite 标签位于「codex测试」标签组。接收方 `INV1.BM_B` 的数据集列表路径为 `/latest/settings/events_dataset_and_pixel`。页面可见一条标为「请求待处理」的行，右侧有 Details 入口。

本次列表复核没有取得该行的业务编号、所有者或协议编号。该候选与 `INV1.P1` 的对应关系、接收方协议列表内容及逐像素权限均待核验。本次无网络样本，接口字段与分页形态均未知。[结构化观测](prototype-observations.json)
