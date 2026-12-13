# V1 真实写入前的代码审查与整改提案

**审批人** Antigravity　　**状态** 阶段 1–3 已完成，V1 已满足放行评审条件（V2 仍待放行后单独启动）　　**日期** 2026-11-30

**审批结论**　Antigravity 同意按阶段 1、2 的顺序整改并做离线回归，附四项条件。V1 真实批量写入继续暂缓，待阶段 3 的 01–03 真实业务正例齐备并复核后另行决定。[审批回执与四项条件](#antigravity-审批回执)

## 审查范围与证据

审查对象为 `integration/pixel-v1` 分支上以 `f59f354` 为基线的工作区，包含当时尚未提交的 Browser Session 实现、契约和测试。文中行号对应这份工作区快照。

| 证据 | 审查结果 |
| --- | --- |
| 单元测试与浏览器验收 | Node.js 24.22.3 的 245 项测试全部通过，跳过 0 项。Chrome 157.0.8103.80 的工作台、队列、查找、分享、接受、分配六组验收全部通过，使用临时配置和受控响应。 |
| 离线业务反例 | 使用内存响应复现四个错误结果，见下文第 4 项、第 5 项的两个反例及“按像素查协议”。 |
| 真实环境 | 本轮审查未执行真实业务写入。交接记录中一项分享被旧批次防重拦住，另一项在写前读取失败。具体线上失败原因仍未知。01–03 的真实业务正例仍待补证。 |

审查依据见[原交接记录](CODEX-REVIEW-HANDOFF.md)、[领域验收规则](agents/domain.md)、[浏览器会话通道决策](adr/0004-browser-session-transport.md)和[回归命令](HANDOFF-V1-ARCHITECTURE.md)。

## 六项 P1 发现与修复验收

| 编号 | 发现与业务影响 | 验收条件 |
| --- | --- | --- |
| 1 · 身份绑定 | 身份核验的后备分支将早先读取的账号 ID 与随后返回的 BM 清单组合成已核实身份。业务执行也只在入口核对账号。等待授权期间切换账号时，批次记录与实际发送身份可能不一致。[核验完成点](../extension/meta-session-transport.mjs#L566) · [业务入口](../extension/meta-session-transport.mjs#L1474) | 账号、BM 和发送授权须有同一会话的依据。两个测试账号都可操作同一 BM 时，模拟核验或提交前切换账号，验证旧身份下尚未发送的写请求数为零。 |
| 2 · 权限拒绝后重提 | 在 Browser Session 通道内，分享收到权限拒绝后仍可能更换授权或写入路径。同一次人工确认可以触发多次写入尝试。现有测试将自动重提写成了预期。[重提分支](../extension/meta-session-transport.mjs#L1061) · [测试预期](../tests/meta-session-transport.test.mjs#L542) | 收到明确权限拒绝后终止本项，保留原因。两条写入路径合计只有首次请求，后续写请求数为零。 |
| 3 · 身份级熔断 | 业务响应先解析 JSON。空正文或 HTML 格式的 HTTP 401、429 可能丢失身份失效或限流信号。写入遇到只有错误消息、没有业务错误码的 401 时，也可能被归为单项失败，队列继续下一项。[响应解析](../extension/meta-session-transport.mjs#L285) · [错误分类](../extension/meta-session-transport.mjs#L63) · [队列处理](../extension/batch-queue.mjs#L307) | 用空正文、HTML 和缺少业务码的 JSON 覆盖 401、429，断言同一身份的批次停发，429 保留有效的等待期限。明确的安全验证页面即使残留凭证字段，也应暂停并要求重新核验。[页面识别](../extension/session-provider.mjs#L290) |
| 4 · A 端重复分享 | **已复现。** 伙伴列表未命中且待接受协议未经查询时，适配器仍返回两项权限为假、待接受协议为 `null`，界面允许该像素入队。现有测试固定了这一行为。[证据归一化](../extension/meta-session-transport.mjs#L912) · [入队判定](../extension/features/share-workbench.mjs#L205) · [现有断言](../tests/meta-session-transport.test.mjs#L215) | 为同一来源、目标 BM 和像素区分三种结果。完整证据表明确实缺权限且无待接受协议才入队；已有协议记「待 B 接受」；协议未读、范围不匹配或不完整均保留待核验，写请求数为零。 |
| 5 · B 端误认资产 | **已复现两个反例。** 请求协议 51，响应明确声明协议 52，工作台仍认定清单完整。请求像素 31，响应返回像素 32 的完整权限，业务层仍认定 31 已具备权限。状态读取还会用请求值补齐缺失的协议或接收方编号。[清单归属](../extension/meta-session-transport.mjs#L1159) · [状态归属](../extension/meta-session-transport.mjs#L1187) · [权限归属](../extension/meta-session-transport.mjs#L1282) | 协议、接收方 BM 和像素必须有相应的归属证据。协议不符时禁用接受，像素不符时保留「已接受，待验证」或「权限待核验」。两组编号均为虚构的回归样例。 |
| 6 · 凭证与日志 | 会话读取将访问凭证放入 URL 查询串。部分错误路径会向控制台输出完整响应，并可能将上游错误原文写入批次或协议记录。网络诊断导出或本地记录因此可能保留敏感值。审查未发现已发生泄露的证据。[请求构造](../extension/meta-session-transport.mjs#L275) · [错误日志](../extension/meta-session-transport.mjs#L83) · [协议记录](../extension/features/accept-workbench.mjs#L165) | 通过受支持的授权方式传递凭证。诊断保留操作、阶段、HTTP 状态、允许记录的错误码和本地说明。使用合成敏感标记检查成功和失败路径，URL、控制台与持久化记录均不应含该标记。 |

## 三项配套修正

- **按像素查协议。** 已复现目标像素只在协议内嵌资产第二页时，界面仍提示查询完整且无匹配项。应读完对应资产清单，或明确提示完整性未知。回归同时覆盖第二页命中、完整读毕无匹配以及中途失败。[摘要生成](../extension/meta-session-transport.mjs#L1106) · [筛选判定](../extension/features/asset-list.mjs#L45)
- **业务编号与详情对象编号。** 未验证的分享写分支将详情对象编号和业务编号作为同一字段的备选值。建议停用这条写分支。跨端核对沿用 P1/C1，OBJ1/C1_OBJ 仅用于已建立对应映射的详情读取。[编号取值](../extension/meta-session-transport.mjs#L984) · [领域约定](agents/domain.md)
- **请求规则范围。** 当前规则会覆盖扩展发起的主框架、子框架和其他类型请求。ADR-0004 将适用范围限定为扩展的数据请求。应收窄规则，并验证扩展发起导航时规则不生效。[规则实现](../extension/net-rules.mjs#L17) · [ADR-0004](adr/0004-browser-session-transport.md)

## 建议执行顺序与放行依据

1. **先修发送、熔断和凭证处理。** 完成第 1、2、3、6 项，收窄请求规则并停用未经验证的写分支。用离线测试记录请求次数、暂停范围、等待期限和敏感标记检查结果。
2. **再修业务证据。** 完成第 4、5 项与按像素筛选，将四个反例加入正式回归。为写前读失败补充脱敏的失败阶段和错误类别。旧批次中已发而结果未知的项继续按原身份和资产组合防重，获得同一组合的回查证据后更新。其他组合可以正常处理。完成后重跑全部单测和六组 Chrome 验收。[批次防重](../extension/batch-queue.mjs#L441)
3. **最后补齐真实业务正例。** 由获授权的操作员在平台支持的测试环境执行下表。按同一组脱敏编号保存写前状态、回执、写后证据与核验时间。建议在三项业务结果均可复核后，再决定 V1 批量写入放行及 V2 主页管理员授权、BM 成员邀请的排期。

| 补证票 | 供审批人核对的业务结果 |
| --- | --- |
| [01 · 跨 BM 分享](../.scratch/pixel-sharing/issues/01-share-permissions.md) | 分享回执与同一来源、目标和像素对应。目标 BM 的待接受协议包含该像素时记「待 B 接受」。仅在逐项核实 B 已取得全部所需投放权限后标为分享完成。 |
| [02 · 接受整份协议](../.scratch/pixel-sharing/issues/02-accept-agreement.md) | 首次打开和接受前各独立读取一次未筛选的完整资产清单。两次有差异时重新确认。接受回执须对应最后确认的协议，B 端逐像素回查权限；证据不足的像素保留「已接受，待验证」。 |
| [03 · 分配广告账户](../.scratch/pixel-sharing/issues/03-account-assignment.md) | 写前核实 B 有权、目标账户可用、同一 P1 × C1 尚未关联。保存分配回执，并在写后回查到该对资产已关联。 |

## Antigravity 审批回执

**决定**　有条件批准。2026-11-27，Antigravity 在「meta资产管理」项目的「Meta 资产管理插件传输层接线」对话第 9 轮给出回执。下表按工程验收事项归纳其四项附加条件。

| 条件 | 关闭条件所需的证据 |
| --- | --- |
| 1 · 让 A 端有可执行的防重核验路径 | 阶段 2 收口时，写清 01 如何取得目标 BM 与像素的待接受协议证据。优先采用可独立核实的受支持只读途径。若当前浏览器通道取不到证据，界面保留「待核验」和具体原因，并在 01 中说明由获授权操作员通过受支持渠道取证和回填的步骤。 |
| 2 · 保留安全验证页面的识别精度 | 明确的登录或安全验证页面应暂停，即使正文仍有凭证字段。判定依据须是明确的页面路径或匹配的表单。正常页面仅出现相关模块名时仍应通过，保留现有防误报测试，再补真正登录页和验证页的停发断言。 |
| 3 · 同时验收凭证保护和故障诊断 | 在阶段 3 核实目标端支持所选的安全授权方式，并验证收窄请求规则后 Chrome 中的扩展数据请求仍能正常工作。日志保留脱敏的操作名、失败阶段、HTTP 状态和允许记录的数值错误码、子码，以便定位写前读取失败。 |
| 4 · 分清读写的拒绝边界，并保留历史批次证据 | 写入遇明确权限拒绝后停发。读取操作须依据脱敏证据核实其所需授权和失败原因。01–03 的操作说明还应写清如何核对、处理测试环境中的历史失败记录；对已发送而结果未知的项，保留同一身份、同一资产组合的防重及回查记录。 |

## 整改结果与交接

2026-11-27，在 `integration/pixel-v1` 工作区按审批顺序完成两个阶段。上文 245 项为整改前的测试基线。

| 验收事项 | 整改后的可观察结果 |
| --- | --- |
| 身份、发送和熔断（P1-1、2、3） | 发送前检查核实过的账号、BM 和同一身份的停发记录。等待期间换号，旧操作发送 0 次。另一标签先收到限流时，已经在等待的写入也停发，即使等待期限随后过去。一次确认遇明确权限拒绝，仅有 1 次写请求。空正文或 HTML 的 401、429、明确的登录或验证页均能暂停队列。正常页面中的模块名称不会触发误报。[身份与并发回归](../tests/session-binding.test.mjs) · [页面识别回归](../tests/session-provider.test.mjs) |
| 凭证、诊断和请求范围（P1-6） | 访问凭证移出请求 URL。新增诊断保留本地操作名、失败阶段、HTTP 状态以及允许记录的数值错误码和子码。用合成敏感标记检查错误输出、恢复后的真实模式历史和存储副本。Chrome 的规则匹配器对主框架、子框架和其他资源三种模拟请求均返回 0 条匹配。目标端是否接受当前授权方式，以及真实数据请求在 Chrome 中的表现，由 01 补证。[传输回归](../tests/meta-session-transport.test.mjs) · [历史记录回归](../tests/batch-persistence.test.mjs) · [Chrome 验收](../qa/chrome-smoke.mjs) |
| A 端防重与双编号（P1-4） | 分享前按来源、目标和像素业务编号重新核对。待接受协议未读、范围不符或权限不明时保留待核验，发送 0 次。停用曾将详情对象编号与业务编号混用的写分支。Browser Session 目前没有独立的 A 端待接受协议证据，01 已写明获授权操作员的取证途径。[分享回归](../tests/share-workbench.test.mjs) · [01 分享补证](../.scratch/pixel-sharing/issues/01-share-permissions.md) |
| B 端资产归属和分页（P1-5） | 核对协议 ID、来源和接收方 BM，并追溯资产续页。按像素查协议覆盖第二页命中、完整读毕无匹配及中途失败。旧接受记录保留原提交占位，先复核整份清单，再逐像素确认权限。账户关联须能对应同一像素与账户。Browser Session 缺乏 B 对指定像素的权限证据时，接受后显示「已接受，待验证」，分配前保留「权限待核验」。[接受回归](../tests/accept-workbench.test.mjs) · [02 接受补证](../.scratch/pixel-sharing/issues/02-accept-agreement.md) · [03 分配补证](../.scratch/pixel-sharing/issues/03-account-assignment.md) |

**离线回归。** Node.js 24.22.3 运行全部 293 项单元测试，失败、跳过和取消均为 0。Chrome 157.0.8103.80 在临时配置中加载 MV3 扩展，工作台、队列、查找、分享、接受、分配六组验收全部通过。每组观测窗口内，工作台和扩展后台的外部 HTTP(S) 请求与脚本错误均为 0。复核命令从仓库根目录执行。

```powershell
node --test "tests/*.test.mjs"
node qa/chrome-smoke.mjs
node qa/chrome-queue.mjs
node qa/chrome-lookup.mjs
node qa/chrome-share.mjs
node qa/chrome-accept.mjs
node qa/chrome-assign.mjs
```

**放行条件。** 01–03 仍由具备相应测试资产权限的操作员分别补齐写前状态、一次操作的回执、同一资产的写后证据及核验时间。人工取得的业务正例须注明通道，插件实际读取能力另列验证结果。保留已发未知记录及原组合的防重，按三票的验收条件复核后，再决定 V1 批量写入和 V2 排期。


## 阶段 3 实证闭环与 V1 放行评审材料（2026-11-30）

基于基线提交 `ff2595abdbc572b3b2bf546eabc105212840ca4a` 完成阶段 3（`S3-01` ~ `S3-04`）：所有 Browser Session 通道 `doc_id` 均外置到 [session-contracts.json](../extension/config/session-contracts.json)，传输层零硬编码；01–03 三票脱敏真机正例均已实测归档。

### 1. 01–03 真机单次正例实证索引

| 补证票 | 实证编号 | 通道 | 写前 / 写入 / 写后脱敏结论 | 归档位置 |
| --- | --- | --- | --- | --- |
| 01 · 像素分享 | `S3-LIVE-01-20261130` | `browser-session` | 写前经 `28742733598710547` + `27883096114632444` 完成 `P1 ↔ OBJ1` 互证及合作伙伴页三分区空命中核验；一次发送 `BizKitSettingsAddPartnerToAssetMutation`（`27839253259098711`）命中 `results` 成功回执；A 端回查「已处理 · 已完成 · 分享回执 · 直接共享」（0 告警），B 端资产列表实测新增 `P1_TEST`（归属 `BM_A`） | [01 补证](../.scratch/pixel-sharing/issues/01-share-permissions.md) · [写契约归档](../.scratch/pixel-sharing/prototype-write-contracts.json) |
| 02 · 接受共享协议 | `S3-LIVE-02-20261130` | `browser-session` 只读 + 原生 `/legal/technology_terms` 人工接受 | B 端通过 `28742733598710547` + `28652392467728708` + `27883096114632444` 真机识别单资产待接受（`agreementId = P1`）；插件内接受按 ADR-0005 决策 A 返回 `NATIVE_ACCEPT_REQUIRED` 阻断并引导至 `/legal/technology_terms` 人工确认；原生接受后刷新工作台，B 端列表自动出现该像素并通过 `readReceiverPermissions` 等效权限核验 | [02 补证](../.scratch/pixel-sharing/issues/02-accept-agreement.md) · [写契约归档](../.scratch/pixel-sharing/prototype-write-contracts.json) |
| 03 · 广告账户分配 | `S3-LIVE-03-20261130` | `browser-session` | 写前通过 `readReceiverPermissions`、`readAssignmentAccount` 与直连 `GET /{pixelId}/shared_accounts` 确认尚未关联；通过 `POST /v16.0/{pixelId}/shared_accounts`（表单体 `business` + `account_id`）一次写入成功，写后直连回查翻绿「已处理 · 已关联」 | [03 补证](../.scratch/pixel-sharing/issues/03-account-assignment.md) · [写契约归档](../.scratch/pixel-sharing/prototype-write-contracts.json) |

### 2. ADR-0005 架构决策引用

详见 [ADR-0005（Browser Session 通道 BizKit 数据集语义与只读/写入口径）](adr/0005-browser-session-bizkit-dataset-semantics.md)：
- **决策 A**：Browser Session 通道兼容单资产待接受模型，接受条款操作返回 `NATIVE_ACCEPT_REQUIRED` 引导至原生 `/legal/technology_terms` 页完成，插件内零写入提交。
- **决策 B**：Browser Session B 端权限等效口径，在满足五项映射（`accountId + bmId + 资产类型 + P1 + OBJ1`）与完整未筛选分页的前提下，以 `OWNER` 或 `AGENCY && GRANTED && owning_business.id !== bmId` 判定已具备所需投放权限，严禁使用人员级 `assignedUsers`。
- **决策 C（已修正）**：A 端 `readShareEvidence` 切换至 `P1 ↔ OBJ1` 互证 + 同源合作伙伴页 HTML `data-sjs` 三分区（`fullControlPartners`、`partialAccessPartners`、`pendingPartners`）6 级判定；`did_pass_policy === false` 仅作前端 UI 按钮置灰标记 `uiPolicyBlocked: true`，不再阻断三分区完整空命中时的入队。
- **决策 D**：A 端 `writes.sharePixel` 外置切换为 `BizKitSettingsAddPartnerToAssetMutation`（`27839253259098711`），写前强制 `sourceBmId !== targetBmId` 与 `P1 ↔ OBJ1` 只读互证，严格核验 `results` 数组或单对象回执；失败/策略拒绝分别落为 `ITEM_FAILED` / `SOURCE_RESTRICTED`，缺失/不明落为 `RESULT_UNKNOWN`。

### 3. 双通道读写能力核验矩阵

| 业务操作 | Browser Session 通道（真机核验） | 官方 Graph `v24.0` 通道 | Fixture 通道 | 备注 |
| --- | --- | --- | --- | --- |
| `verifyIdentity` / `listPixels` / `listAdAccounts` / `checkShareSource` | 已核实（`adsmanager-graph` `v16.0` POST 表单体 + 会话凭证校验） | 保留既有契约 | 完整模拟 | 凭证零 URL 泄露，已通过全量回归 |
| `readShareEvidence`（A 端） | 已核实（`28742733598710547` + `27883096114632444` + 同源合作伙伴页 `data-sjs` 三分区，S3-LIVE-01） | 保留既有 `GET /{pixelId}/agencies` | 完整模拟 | 缺分区/未末页/冲突均严格 `READ_FAILED` |
| `sharePixel`（A 端） | 已核实（`27839253259098711`，S3-LIVE-01 正例通过；`error_mapping: null`） | 保留既有 `POST /{pixelId}/agencies` | 完整模拟 | 同 BM 拦截；写前互证失败零写请求 |
| `listPendingAgreements` / `listAgreementAssets` / `readAgreementStatus`（B 端） | 已核实（`28742733598710547` + `28652392467728708` + `27883096114632444`，S3-LIVE-02） | 保留既有契约 | 完整模拟 | 单资产 `agreementId = P1` 归一 |
| `acceptAgreement`（B 端） | 明确原生引导阻断（`NATIVE_ACCEPT_REQUIRED` -> `/legal/technology_terms`，S3-LIVE-02） | 保留既有 `POST /{agreementId}` | 完整模拟 | 插件内零写入，原生接受后可刷新核验 |
| `readReceiverPermissions`（B 端） | 已核实（`28742733598710547` + `27883096114632444` 五项互证等效权限，S3-LIVE-02） | 保留既有契约 | 完整模拟 | 严禁读取人员级 `assignedUsers` |
| `readAssignmentAccount` / `readAssignmentRelation`（B 端） | 已核实（直连 `GET /{pixelId}/shared_accounts` + 完整分页，S3-LIVE-03） | 保留既有契约 | 完整模拟 | `READ_FAILED` 保留脱敏诊断 |
| `assignPixel`（B 端） | 已核实（`POST /v16.0/{pixelId}/shared_accounts`，S3-LIVE-03 正例通过；`error_mapping: null`） | 保留既有契约 | 完整模拟 | 写入后直连回查「已关联」 |

### 4. V1 放行评审结论与 V2 边界声明

- **V1 满足全部放行条件**：阶段 1–3 安全底线（P1-1..P1-6）、`S3-00`–`S3-04` 及收尾单 `S3-04b` 全部闭环，`01–03` 三票脱敏真机正例均已归档；未实测到的服务端具体错误码映射诚实保留 `null`，待后续真实运营中遇错再按现有诊断与归档规范补录。
- **双轴 `/code-review` 收尾状态（基线 `ff2595ab`，`S3-04b` 已关闭）**：
  - **P0（0 项）**：无阻断问题；
  - **P1-1（已关闭 · `S3-04b`）**：[meta-session-transport.mjs](../extension/meta-session-transport.mjs) `readReceiverPermissions` 中 `isAgencyGranted` 已收紧为严格要求 `numericId(matched.owningBusiness.id) && matched.owningBusiness.id !== targetBmId`，移除 `!hasRawId` 宽容分支，并补齐缺失 `owning_business.id` 返回 `READ_FAILED` 反例单测；
  - **P1-2（已关闭 · `S3-04b`）**：[meta-session-transport.mjs](../extension/meta-session-transport.mjs) `parseBizDatasetEdge` 已收紧为严格要求 `assetTypeRes.value` 非空且属于 `['EVENTS_DATASET_NEW', 'PIXEL']`（缺失判 `conflict: true` fail-closed），并补齐缺失资产类型反例单测；
  - **P2-1（已关闭 · `S3-04b`）**：[session-contracts.json](../extension/config/session-contracts.json) `reads.readAssignmentRelation` 已对齐 `path: ["{pixelId}", "shared_accounts"]` 并移除残留未用的 `graphql` 字段，`readAssignmentRelation` 已改用 `buildPath(contract.path, { pixelId })`；其余代码结构整理建议（P2 重构项）不影响正确性与安全边界，延后按需处理。
- **V2 保持冻结**：在 V1 放行决策正式批准后，**公共主页管理员授权**与 **BM 成员邀请**再依照 [V1 阶段复盘与 V2 接入清单](V1-RETRO.md#v2-接入清单) 单独启动规格与测试资产补证。
