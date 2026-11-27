# 工作台功能接入

在 `features/registry.json` 数组中登记一个本地模块。模块与配置路径均相对于 `features/`。

```json
{"module":"./asset-lookup.mjs","contracts":"./asset-lookup.contracts.json"}
```

模块的默认导出有 `id`、`label`、`roles` 和 `mount` 四项。角色使用 `["A"]`、`["B"]` 或 `["A","B"]`。每次进入页面都会取得新容器，`mount` 可以返回 Promise。

```js
export default {
  id: 'lookup', label: '资产查找', roles: ['A', 'B'],
  async mount({ root, adapter, context, mode, signal, sessionSignal }) {
    const result = await adapter.execute('listPixels', {}, context);
    if (signal.aborted) return;
    root.textContent = result.ok ? String(result.data.length) : result.message;
  }
};
```

`context` 含 `accountId`、`accountName`、`bmId`、`bmName`、`role` 和 `mode`。保存记录时以 `mode + accountId + bmId` 分隔当前上下文。测试 A 账号和 BM 为 10001、20001，B 为 10002、20002。页面导航会终止 `signal`。切换账号、BM、数据来源、重新核验或关闭工作台会终止 `sessionSignal`。已确认批次应绑定后者，切换导航不应停止调度。

`adapter.availability(operation)` 查询契约。调用 `await adapter.execute(operation, input, context)` 返回 `{ok:true,data}` 或 `{ok:false,code,message}`。真实写契约使用稳定名称 `sharePixel`、`acceptAgreement`、`assignPixel`。查询、写入和写后核验分别命名，由功能模块判断业务后置条件。

分享方收到明确的来源 BM 分享限制后，可通过可选只读操作 `checkShareSource` 重新核实。输入为当前 `sourceBmId`，工作台核对响应中的相同业务编号和布尔值 `allowed`。只有 `allowed === true` 才允许恢复该来源。此结构是工作台的业务契约，真实平台字段仍须补证并在配置中映射。只读契约缺失时保留停发状态。

## 本地测试配置

每个业务操作只登记一次，其他功能可复用已注册的操作。独立 JSON 配置示例：

```json
{"version":1,"fixture":{"reads":{"listPixels":{}},"writes":{}}}
```

在同一个模块命名导出 `fixtureHandlers`，以业务名称为键。例如 `export const fixtureHandlers = { listPixels: (input, context) => [] };`。处理函数可返回脱敏数据、Promise，或显式的成功或失败结果。测试数据只能在 `fixture` 模式生效。

## 真实契约和传输

业务参数名和已核实的线上字段名不同时，可用 `paramNames` 指定对应关系。在 `responsePath` 取出的对象上，用 `responseFields` 将响应字段投影到工作台需要的结构。字符串按点分路径读取，`fields` 组合子对象，`list` 配合 `fields` 逐行读取数组。字段缺失时保留缺失状态。下面使用虚构字段说明配置格式。

```json
{
  "params": ["businessId"],
  "paramNames": {"businessId": "asset_number"},
  "responsePath": ["sample"],
  "responseFields": {
    "items": {"list": "assets", "fields": {"businessId": "asset_number", "name": "display_name"}},
    "page_info": {"fields": {"has_next_page": "paging.more", "end_cursor": "paging.cursor"}},
    "pendingAgreement": {"from": "agreement", "fields": {"agreementId": "agreement_number"}}
  }
}
```

对可选子对象使用 `from`。例中 `agreement: null` 会得到 `pendingAgreement: null`，响应未提供该字段时则保留缺失。业务逻辑可据此区分明确查无和证据不足。

`config/live-reads.json` 和 `config/live-writes.json` 分别保存读取和写入操作表。随包提供 Graph v24.0 的五个公开操作，覆盖像素分享、协议接受、广告账户分配，以及读取伙伴和广告账户关联。适配器用 `documented:true` 和对应的 `profile` 选择响应处理逻辑。权限明细、协议资产清单等前序读取仍需单独配置。缺失项返回 `CONTRACT_UNCONFIGURED`，契约版本不匹配返回 `CONTRACT_VERSION_MISMATCH`。

依照 [ADR-0002](../docs/adr/0002-operation-identifiers.md)，在确认官方文档、真实授权与业务证据后才配置对应操作。`verified` 为 true，`documentation` 指向平台文档，`apiVersion` 指定明确版本。`path` 是路径段数组，可用 `{bmId}` 等数字业务编号占位，`method` 对应只读 GET 或写入 POST，`params` 是参数名列表，`responsePath` 是成功数据的逐层字段。可选 `errors` 将明确的错误码或「错误码.子码」映射到 `{code,message}`。缺乏已核实的写入回执时，业务结果保持待核验。

`createEnvironment({readJSON,features,liveTransport})` 支持注入传输。`createGraphTransport({authorize,fetchImpl})` 构造 HTTPS Graph 请求。发行包的主机权限限于 `https://graph.facebook.com/*`，使用 OAuth bearer。生产连接、模式偏好和批次的存储键，以及每个业务调用的参数与返回值，见[工程架构与联调交接](../docs/HANDOFF-V1-ARCHITECTURE.md)。


正常工作台在首次需要真实授权时读取 `config/authorization.json`。默认来源为 `chrome.storage.local`。扩展受信任页面通过 `runtime-config.mjs` 的 `setGraphConnection`、`getGraphConnectionInfo`、`clearGraphConnection` 设置、查看或清除本机连接。核验成功后，后续业务请求绑定已核实的账号和 BM。原有部署也可以通过授权配置选择随包提供的 `./providers/<name>.mjs`，继续导出 `authorize(context, operation)`。
