# Browser Session 通道 B 端 BizKit 数据集语义与只读口径

状态：V1 真实模式 Browser Session 通道正式决策（双态兼容官方 Graph 通道）。

## 上游依据与与既有文档的关系

- [业务术语表](../../GLOSSARY.md)：沿用「像素」「共享协议」「所需投放权限」「待 B 接受」「已具备权限」「权限待核验」等核心术语。
- [领域文档与工程验收规则](../agents/domain.md#工程验收规则)：沿用业务编号 `P1` 与内部对象编号 `OBJ1` 的五项映射核对规则、严格分页判据（`page_info.has_next_page === true` 且游标非空不重复）、双通道业务边界及故障熔断规范。
- [外置操作标识（ADR-0002）](0002-operation-identifiers.md)：沿用“稳定业务操作名与传输契约解耦”的外置配置原则，所有网页私有 GraphQL `doc_id` 外置于 `extension/config/session-contracts.json`，严禁硬编码于传输实现。
- [Browser Session 传输通道（ADR-0004）](0004-browser-session-transport.md)：在双通道并行架构下，补充并明确 B 端接收方权限核验与单资产待接受的业务语义边界；官方 Graph `v24.0` 通道维持原有模型完全不变。

## 背景

在现网 Meta Business Suite / BizKit（`events-dataset-new`）真机抓包与全量 HAR 核验中，发现两项与传统 Graph 多资产共享协议假设不同的平台客观事实：

1. **跨 BM 分享无多资产共享协议对象**：`/settings/requests` 列表为空，全量 HAR 响应中 `agreement_id` 与 `sharing_agreement` 均为 `0`；接收方 B 端通过资产表行与资产待接受提示体现单资产待接受状态，且同意平台条款（`/legal/technology_terms`）须在 Meta 原生 BM 页面完成。
2. **BizKit 网页端不返回细分权限任务数组**：现网捕获的 BizKit 资产列表、状态横幅与待接受提示响应中，均不存在 `ADVERTISE`、`ANALYZE`、`permitted_tasks` 或 `taskIDs`（`CONFIRMED_ABSENT_IN_CAPTURE`）；而节点上可能存在的人员级 `assignedUsers` 仅代表当前个人成员分配，不能等同于 BM 级投放权限。

## 决策内容

### 决策 A（单资产待接受双态兼容与原生条款页引导）

1. **双态兼容**：官方 Graph `v24.0` 通道维持“整份多资产共享协议”模型与对应接口语义不变；Browser Session 通道在 B 端采用“单资产待接受”只读适配模型。
2. **外置只读契约白名单**：Browser Session 通道仅接入经现网 HAR 实锤的 3 个只读 BizKit GraphQL `doc_id`（外置于 `extension/config/session-contracts.json`，传输层严禁硬编码或编造其他 `doc_id`）：
   - `BizKitSettingsBusinessAssetsListPaginationQuery`：`docId = "28742733598710547"`（历史 `24040566188906095` 已失效，严禁使用）
   - `BizKitSettingsAssetStatusBannerQuery`：`docId = "27883096114632444"`
   - `BizKitSettingsPendingAssetNoticeQuery`：`docId = "28652392467728708"`
3. **正面核实与单像素归一**：严禁猜测尚未实测到的非 `GRANTED` 状态枚举字符串。`listPendingAgreements` 须使用未筛选条件（`searchTerm: ""`）从首页完整遍历 `28742733598710547` 至 `page_info.has_next_page === false`，仅对 `relationshipToBusiness === 'AGENCY'` 且 `viewer_permission_request_status !== 'GRANTED'` 的候选节点调用 `28652392467728708`，正面核实 `data.asset.business_object_id === OBJ1`、`assetType === 'EVENTS_DATASET_NEW'` 且 `owningBusiness.id` 有效且不等于当前 `bmId`，并经 `27883096114632444` 完成 `P1 ↔ OBJ1` 无歧义互证后，以 `agreementId = P1` 归一为单像素待接受条目输出（展示为「待 B 接受」）。无法正面核实者保守忽略或标记「完整性未知」，绝不误判。
4. **条款确认原生引导与零写入**：由于跨 BM 单资产接受涉及 `/legal/technology_terms` 条款确认，Browser Session 通道的 `writes.acceptAgreement` 改为明确阻断（`NATIVE_ACCEPT_REQUIRED`），严禁发送 `POST /{agreementId}` 或未核实写提交，明确引导操作员前往 Meta 原生 BM 设置页确认 `/legal/technology_terms` 条款后返回工作台刷新核验。刷新后仅当同一接收方 BM 满足 `relationshipToBusiness === 'AGENCY'`、`viewer_permission_request_status === 'GRANTED'`、有效 `owning_business.id !== bmId` 且 `P1 ↔ OBJ1` 无歧义互证时，方可读出 `status: 'accepted'`。

### 决策 B（Browser Session B 端权限等效口径）

1. **双态兼容**：官方 Graph `v24.0` 通道维持 `ADVERTISE` / `ANALYZE` 细分权限核验不变；Browser Session 通道因网页端确认缺少该字段集合（`CONFIRMED_ABSENT_IN_CAPTURE`），采用以下等效核验口径。
2. **五项映射与完整分页前提**：`readReceiverPermissions` 必须在同一已核实身份下，未筛选完整遍历 `28742733598710547`（查询变量对齐现网 HAR：`assetFilters: {}`、`globalFilters: {}`、`includeDiscoveryAssets: false`、`searchTerm: ""`）至 `has_next_page === false`，核实 `data.node.id === bmId`，并经 `27883096114632444` 核对 `data.business_object_rendered_in_ui.__typename === 'OffsiteSignalContainerBusinessObject'`、`id === OBJ1` 与 `primary_container_id === P1`，完成 `accountId + bmId + 资产类型（EVENTS_DATASET_NEW / PIXEL） + P1 + OBJ1` 五项强互证且排除一对多 `OBJ1` 歧义。
3. **等效权限判定与人员级字段隔离**：在满足上述前提时，仅当 `relationshipToBusiness === 'OWNER'`（且归属不与 `bmId` 冲突）或 `(relationshipToBusiness === 'AGENCY' && viewer_permission_request_status === 'GRANTED' && owning_business.id !== bmId)` 时，等效视为该接收方 BM 对 `P1` **已具备所需投放权限**（返回 `{ advertise: true, analyzeEvents: true }`）。当现网 `28742733598710547` 节点未返回 `owning_business` 字段（`!hasRawId`）时，在满足完整分页、`node.id === bmId`、`P1 ↔ OBJ1` 五项互证及上述 `OWNER` 或 `(AGENCY && GRANTED)` 条件下等效放行；一旦响应包含 `owning_business.id`，则仍须为纯数字且不与 `bmId` 冲突（`OWNER` 须 `=== bmId`，`AGENCY` 须 `!== bmId`），否则 fail-closed 返回 `READ_FAILED`。严禁读取或将人员级 `assignedUsers` 权限当作 BM 级权限。
4. **保守阻断与写阶段熔断**：五项互证任一失败、一对多歧义、归属 BM 不符、状态非 `GRANTED` 或分页不完整，一律 fail-closed 返回 `READ_FAILED`（权限待核验）。若实际分配广告账户阶段因隐藏权限差异被 Meta 服务端拒单，仍按既有单项失败与身份/平台级全局熔断规则处理。

### 决策 C（A 端 BizKit 伙伴分区与策略受限只读核验）

1. **放弃失效 Graph 端点**：Browser Session 通道的 A 端 `readShareEvidence` 彻底放弃失效的 `/{pixelId}` 嵌套 `assigned_partners` 与 `/{pixelId}/agencies`，切至现网 HAR 实锤的「`P1 ↔ OBJ1` 互证 + BizKit 合作伙伴页签 HTML Relay preload（`<script type="application/json" data-sjs>`）只读分区」模型；官方 Graph `v24.0` 通道保持原有 `readShareEvidence` 语义不变。
2. **外置契约与两阶段只读核验**：
   - **第一步（`P1 ↔ OBJ1` 五项互证）**：外置复用 `28742733598710547` 与 `27883096114632444`，在同一 A 端已核实身份下对 `sourceBmId` 完成未筛选全量分页与一对一 `P1 ↔ OBJ1` 互证；分页不完整、归属不符或一对多 `OBJ1` 歧义一律 fail-closed 返回 `READ_FAILED`。
   - **第二步（同源合作伙伴页 HTML 拉取与双锚点解析）**：按外置路径拉取 `https://business.facebook.com/latest/settings/events_dataset_and_pixel?business_id={sourceBmId}&selected_asset_id={objId}&selected_asset_type=events-dataset-new&detail_view_tab=PARTNERS`（使用 `credentials: 'include'`、`cache: 'no-store'`、`redirect: 'follow'`，响应经 `detectAuthPageIssue` 优先捕获 `www.facebook.com/login` / `/checkpoint` 登录或安全验证跳转后，执行严格同源 `https://business.facebook.com` 校验与请求前后 `sessionRevision` / `identityError` 绑定）。解析 `<script type="application/json" data-sjs>` 时须严格锚定 `(sourceBmId, OBJ1)`，支持同页多块 `data-sjs` 安全合并并在跨资产/跨 BM 冲突时立即剪枝或阻断。
3. **结构分区语义与 6 级判定优先级**（兼容现网前端 UI 按钮置灰与后端真实策略核验分离）：
   1. **分区/锚点矛盾** → `READ_FAILED`；
   2. **`pendingPartners` 严格命中**：`partner_agencies.edges` 命中 `targetBmId` 且 `asset_assigned_permissions.__typename === 'BusinessAssetPartnerAssignedPermissionsPendingPartner'`、`agency_business.id === targetBmId` → 返回 `pendingAgreement: { agreementId: P1, sourceBmId, targetBmId, status: 'pending', pixelIds: [P1] }`（「待 B 接受」，跳过重提）；
   3. **`fullControlPartners` 命中**：`partner_agencies.edges` 命中 `targetBmId` → 返回 `permissions: { advertise: true, analyzeEvents: true }`（「已具备权限」）；
   4. **`partialAccessPartners` 命中**：`partner_agencies.edges` 命中 `targetBmId` → 因缺乏细分投放权限证明，返回 `permissions: {}`（保守落入「权限待核验」）；
   5. **三分区完整空命中否定结论**：仅当 `fullControlPartners`、`partialAccessPartners`、`pendingPartners` 三个分区均存在、所有边可识别且 `page_info.has_next_page === false`、均未命中 `targetBmId` 时，返回 `pendingAgreement: null` 与 `permissions: { advertise: false, analyzeEvents: false }`；其中 `can_viewer_assign_to_agency_business_result.did_pass_policy === false`（含 `DenyIfPixelSharingNotAllowedRule`）在现网对齐 ADR-0004 背景——仅反映 Meta 网页前端「指定合作伙伴」按钮置灰提示，可附加纯只读标记 `uiPolicyBlocked: true` 供诊断，**不再阻断只读入队与提交**（真实后端策略/权限拒单交由 `checkShareSource` 与 `sharePixel` 写入阶段把关）；
   6. **其余不完整/未翻页**：任一分区缺失、结构异常或 `has_next_page !== false`（如为 `true` 需翻页）且未命中目标时，无论 `did_pass_policy` 取何值，均严禁伪造否定结论，必须 fail-closed 返回 `READ_FAILED`。

### 决策 D（A 端 BizKit 数据集跨 BM 分享写入与回执核验）

1. **放弃失效 `/agencies` 写端点并外置 BizKit 分享契约**：Browser Session 通道的 `writes.sharePixel` 彻底放弃失效的 `/{pixelId}/agencies`（`EAAG` + `permitted_tasks`），切换至 `strategy: "graphql"`（`path: []`），将真实写操作外置到 `extension/config/session-contracts.json`：
   - 写 Mutation：`BizKitSettingsAddPartnerToAssetMutation`（`docId = "27839253259098711"`）；
   - 写前互证复用只读查询：`graphqlQueries.assetList`（`28742733598710547`）与 `graphqlQueries.statusBanner`（`27883096114632444`）；
   - 写固定参数：`constants.taskIDs` 与 `constants.surfaceParams` 全部配置化外置，传输层严禁硬编码任何 `doc_id`。
2. **写前守卫与 `P1 ↔ OBJ1` 强互证前提**：
   - 发送写请求前须通过公共输入校验并显式拦截 `input.sourceBmId === input.targetBmId`（返回 `INVALID_INPUT` 且零网络发送）；
   - 通过 `28742733598710547`（以只读方式执行，避免写前读取误分类为 `RESULT_UNKNOWN`）完整未筛选遍历 `sourceBmId` 资产列表至 `has_next_page === false`，并经 `27883096114632444` 完成 `P1 ↔ OBJ1` 一对一互证；
   - 分页不完整、归属不符、像素缺失或命中一对多 `OBJ1` 歧义时，一律 fail-closed 返回 `READ_FAILED` 且严禁发送任何写 Mutation。
3. **严格回执核验与错误分层**（严禁仅凭 HTTP 200 判成功）：
   - 对 `data.business_settings_add_partner_to_asset_connection.results` 归一化（兼容单对象或数组）：
   - 出现明确 `result_type === 'FAILURE'`、单项错误或明确策略拒绝标记（如 `did_pass_policy === false` / `failing_rules`）时，分别按平台真实后端拒绝返回 `SOURCE_RESTRICTED`（策略拒绝）或 `ITEM_FAILED`（单项拒单，不自动重提）；
   - 非空且全部条目均严格为 `result_type === 'SUCCESS'`（且若回传资产/伙伴 ID 则不得与 `OBJ1` / `targetBmId` 冲突）时，方可通过 `publicAcknowledgment('sharePixel', input, { success: true })` 返回 `acknowledged: true`；
   - `results` 缺失、`null`、空数组、未知状态或回传 ID 冲突一律保守返回 `RESULT_UNKNOWN`；HTTP `401`/`429`、`code 190`/`190.459`/`613` 与登录/安全校验页跳转继续触发身份/平台级全局熔断。
4. **双通道隔离不变**：官方 Graph `v24.0` 的 `writes.sharePixel`（`/{pixelId}/agencies`）与 Fixture 模式契约及行为保持完全不变。

## 影响与约束

- `ContractTransportAdapter` 对外仍保持统一的 `readShareEvidence`、`sharePixel`、`readReceiverPermissions`、`listPendingAgreements`、`listAgreementAssets`、`readAgreementStatus` 与 `acceptAgreement` 操作名；
- `assignPixel`、原始 HTML/会话凭证零泄露及既有安全与分页底线保持不变；
- Fixture 模式与官方 Graph `v24.0` 通道的契约准入与行为保持完全不变。
