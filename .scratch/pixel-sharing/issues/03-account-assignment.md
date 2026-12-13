Status: ready-for-human
Type: task
Blocked by: 无

# 03 核实广告账户分配前后的关联和错误范围

本票负责 [09 广告账户分配工作台](09-assign-workbench.md)的线上联调补证。具备受支持的真实契约配置和授权测试资产后核验实际结果；09 的代码、UI 与 TDD 验收可独立完成。

**要回答的问题**　对一个像素与一个目标广告账户的组合，什么证据能确认分配完成，哪些错误影响该项、整个账户或整个批次？

**外部测试资产**　由有权限的操作员选用 B 名下可操作的广告账户，以及 B 已具备全部所需投放权限的像素。正例选择写前可核实尚未关联的组合，可以直接使用历史已共享的像素。原样本 Ew011 的 C1 已停用；B-JSON-06 对 C1 的 `PIXEL`、`EVENTS_DATASET_NEW` 均返回空，广告账户分配提交为 0。[原型报告 P08](../prototype-contract-report.md)

## 验收条件

- [ ] **写前。** 在正常 Meta 界面或平台支持的接口记录 B 的操作身份、像素与广告账户业务编号（P1、C1）、像素权限和账户可操作状态，核实该对资产尚未关联，保留读取范围和时间。已核实关联的组合记「已关联」并跳过。历史空结果只说明当时可见的范围。
- [ ] **分配回执。** 对符合条件的组合完成一次实际分配，保存显示提交结果的脱敏回执、操作时间及对应 P1/C1 的依据。结果不明时保留「结果待核验」，再次提交前先核验该组合。
- [ ] **写后。** 重新读取同一组合的关联，记录可核实 P1 已关联 C1 的界面结果或受支持接口的结果，以及时间和测试 BM。用 P1/C1 对照写前、回执、写后。OBJ1/C1_OBJ 仅在已建立映射的详情读取中使用。回查仍为空或身份、范围不清时保留待核验。
- [ ] **核对错误影响范围。** 按下表登记平台实际可见的错误说明、证据编号、影响对象和预期处理。可独立使用团队已有的脱敏错误记录，尚无实测样本的类别标注待补证，不推定平台错误码。

| 错误范围 | 判定依据及批次处理 |
| --- | --- |
| 单项 | 错误明确只涉及一个像素与账户的组合。该分配项记失败，继续其余项，包括同一账户的其他像素。 |
| 账户 | 平台明确指出目标账户不可用或当前身份无权操作该账户。记录账户及原因，跳过该账户剩余未发项，继续其他账户，保留已成功和已发但结果不明的项。 |
| 全局 | 登录失效、平台限流或安全验证影响当前操作环境。暂停整批，保留每一分配项的现有结果和进度。 |

- [ ] **归档。** 将写前、回执、写后脱敏证据与错误样本分别编号，在[写契约占位](../prototype-write-contracts.json)登记有依据的正例及错误映射。未核实字段保留 `null`。线上配置限于平台文档支持的操作和版本。[规格](../spec.md) · [ADR-0002](../../../docs/adr/0002-operation-identifiers.md) · [ADR-0003](../../../docs/adr/0003-serial-queue.md)

## Comments

2026-11-27。操作员报告的第三方分配模板与 Meta 公开指南均指向像素的 `shared_accounts` 关系。指南示例使用 `ad_account`，官方 Python SDK 24.0.0 的写方法使用 `account_id`，读方法支持按 `business` 查询关联。联调需记录实际使用的版本、参数及回查范围。[Meta 像素分享指南](https://developers.facebook.com/docs/business-management-apis/business-asset-management/guides/business-pixel-sharing/) · [Meta SDK 的读写方法](https://github.com/facebook/facebook-python-business-sdk/blob/24.0.0/facebook_business/adobjects/adspixel.py#L574-L633)

取证需使用 Ew011 名下可操作的广告账户，先核实 B 对 P1 的投放权限及选定账户与 P1 尚未关联。C1 在上次观察中已停用，本轮未重查。分配回执和写后关联须对应写前的同一像素与账户。如果使用获准的其他测试账户，另记脱敏编号。[候选契约](../prototype-write-contracts.json)

阶段 3 联调先执行[测试环境历史记录核对](01-share-permissions.md#测试环境历史记录核对)。已发的 P1 × C1 仅以原接收方 BM 下同一组合的关联证据核销。尚不能核实的项继续保留「结果待核验」。另选独立测试组合时，重新记录账户可操作及该像素的两项投放权限。

Browser Session 暂缺可核实 B 对指定 P1 两项权限的读取契约，工作台在分配前保留「权限待核验」，该组合的写请求数为 0。03 的真实正例由获授权的操作员在平台支持的渠道先核实 B 的全部所需权限，再完成单项分配和同一 P1 × C1 的写后回查。核对关联时须确认返回的根像素，续页还须核对像素、BM 和游标；分页证据不完整时保留待核验。


### 2026-11-30 真机单次正例归档（`S3-LIVE-03-20261130`）

- **通道与时间**：`browser-session` · `2026-11-30`（脱敏代号 `BM_B`、`P1_TEST`、`C1_TEST`）
- **写前核验**：经 `readReceiverPermissions`（ADR-0005 决策 B 等效权限核验）、`readAssignmentAccount`（核验可操作广告账户 `C1_TEST`）与直连 `GET /{pixelId}/shared_accounts`（归属 `BM_B`）确认 `P1_TEST × C1_TEST` 写前尚未关联。
- **单次写入与回执**：向 `POST https://adsmanager-graph.facebook.com/v16.0/{pixelId}/shared_accounts` 提交表单体参数 `{ business, account_id }`（配合 `credentials: 'include'` 与会话令牌），一次写入成功。
- **写后结果**：写后经直连 `GET /{pixelId}/shared_accounts`（`fields=id,account_id,name`）回查命中 `C1_TEST`，工作台状态翻绿「已处理 · 已关联」。
- **历史防重与未测反例**：既有已发未知组合的防重与单/全批熔断保护保持不变；真实服务端返回的账户级或单项级错误码映射尚未在真机触发，对应 `error_mapping` 诚实保留 `null`。[写契约归档](../prototype-write-contracts.json)
