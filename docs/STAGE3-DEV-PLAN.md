# V1 阶段 3 开发与真机闭环执行文档

**分支** `integration/pixel-v1`　　**日期** 2026-11-30　　**状态** S3-00 ~ S3-04 已全部完成，V1 已满足真实批量写入放行评审条件（V2 仍待放行后单独启动）。

**前置基线**　阶段 1 与阶段 2 离线安全整改已通过审批，Node.js `293 / 293` 项单元测试与 Chrome 157 六组验收脚本全部通过（真实资产写入 `0` 次）。

**执行目标**　在不突破六项 P1 安全与一致性底线的前提下，完成 Browser Session 真机只读边界验证、`01–03` 真实业务正例取证与缺失只读契约补齐，打通 V1 真实模式闭环并满足 V1 批量写入放行评审条件。

**上游依据**
- [V1 真实写入前的代码审查与整改提案](ANTIGRAVITY-V1-REVIEW.md)
- [V1 阶段复盘与 V2 接入清单](V1-RETRO.md)
- [领域文档与工程验收规则](agents/domain.md#工程验收规则)
- [真实模式引入浏览器会话传输通道（ADR-0004）](adr/0004-browser-session-transport.md)
- [Browser Session BizKit 数据集语义与只读/写入决策（ADR-0005）](adr/0005-browser-session-bizkit-dataset-semantics.md)
- [业务术语表](../GLOSSARY.md)
- [01 · 跨 BM 分享补证](../.scratch/pixel-sharing/issues/01-share-permissions.md) · [02 · 接受整份协议补证](../.scratch/pixel-sharing/issues/02-accept-agreement.md) · [03 · 分配广告账户补证](../.scratch/pixel-sharing/issues/03-account-assignment.md)

---

## 一、执行边界与 Codex 协作变通约定

为确保 Codex 在不触发权限越界、凭证风险或盲猜接口的前提下顺利推进，本阶段严格实行「人机分工」与「目标锁定、路径可变通」机制：

### 1. 人机分工红线

| 执行方 | 明确职责（Allowed） | 严禁动作（Forbidden） |
| --- | --- | --- |
| **Codex（纯离线工程交付，真实写入 = 0）** | 1. 锁定当前阶段 1+2 基线提交；<br>2. 根据操作员提供的**脱敏样本与诊断码**，修改 `extension/` 传输与契约配置；<br>3. 编写脱敏样本校验、边界兼容代码、单测与 Chrome 157 离线回归；<br>4. 按模板更新评审与放行材料。 | 1. 严禁自行登录真实 Meta 账号或操作线上资产；<br>2. 严禁基于猜测补写未获实测证实的私有 GraphQL / Graph 端点与字段；<br>3. 严禁为打通闭环而削弱 P1-1..P1-6 安全与归属校验。 |
| **获授权操作员（受控测试环境实测）** | 1. 在已登录测试 Chrome 执行**零写入**只读冒烟；<br>2. 在独立测试环境或官方受支持渠道执行 `01–03` 单次正例并完成写前/回执/写后取证；<br>3. 按第三节模板提供**脱敏响应样本与诊断信息**。 | 1. 严禁将 `EAA*`、`fb_dtsg`、`c_user` Cookie 或原始报错堆栈直接粘贴进仓库文件、测试快照或交接日志。 |

### 2. 不可妥协的目标 vs 可变通的工程路径

- **不可妥协的执行目标**：打通 A 端像素分享预检与单次分享、B 端共享协议整份核对/接受/逐像素权限回查、B 端广告账户分配与回查，使 V1 真实模式具备可复核的正反例证据，进入 **V1 批量写入放行评审**。
- **不可妥协的安全底线（P1-1..P1-6）**：身份严格绑定（`sessionRevision` + 切换停发）、收到明确权限拒绝后不自动重提、HTTP 401/429 与明确登录/安全验证页触发身份级熔断、证据不足不伪造否定结论、协议/BM/像素严格归属校验与完整分页判据、访问凭证与上游原文严禁进入 URL / 控制台 / 本地持久化。
- **受阻时的处理**　先记录受限的通道、操作和证据，再推进现有规格内可独立验证的工作。涉及两端交换核验摘要时，适用 S3-03 的单独规格审批条件。

---

## 二、阶段 3 任务拆解（`S3-00` ~ `S3-04`）

### `S3-00` · 锁定 Stage 1+2 离线基线

- **执行方**：Codex
- **任务内容**：
  1. 检查 `integration/pixel-v1` 当前工作区变更，剔除任何临时日志或调试残留；
  2. 为已通过审批的 Stage 1 + Stage 2 代码、契约、文档与测试创建干净独立的 Git 基线提交；
  3. 在提交说明或交接记录中固定基线 Commit Hash 及复现结果（Node.js 24 单元测试 `293 / 293` 通过、Chrome 157 六组验收全部通过、外部请求与脚本错误均为 `0`）。
- **验收标准**：工作区干净可检出，后续 Stage 3 联调改动均建立在该基线提交之上。

**本地基线提交** `ff2595abdbc572b3b2bf546eabc105212840ca4a`。本次从 Git 暂存区导出独立副本运行测试。Node.js 24.22.3 的 293 项测试全部通过，失败、跳过、取消均为 0。Chrome 157.0.8103.80 的工作台、队列、查找、分享、接受和分配六组验收全部通过。七条命令退出码均为 0。各观测窗口内工作台与扩展后台的外部 HTTP(S) 请求和脚本错误均为 0，真实资产写入 0 次。S3-01 回传样本时使用此提交标识扩展版本。

---

### `S3-01` · 真机只读冒烟与三项边界定性（零写入）

- **执行方**：操作员真机只读实测 → Codex 归档诊断并落地只读适配
- **操作范围**：在已登录测试 Chrome 中加载 `extension/`，切换到真实模式，**仅执行只读操作**（身份核验、像素查找、A 端分享预检 `readShareEvidence`、B 端待接受协议列表 `listPendingAgreements`），**写请求数为 0**。
- **必查 3 项边界**：
  1. **Bearer 头与无 Cookie 模式兼容性**：核实 [meta-session-transport.mjs](../extension/meta-session-transport.mjs#L288) 中 `callAdsGraph` 采用 `Authorization: Bearer <token>` + `credentials: 'omit'` 请求 `adsmanager-graph.facebook.com/v16.0` 时，真实服务端是否正常放行；
  2. **同源重定向与 DNR 范围**：核实 [session-provider.mjs](../extension/session-provider.mjs#L130) 中 `sameOriginPageUrl` 在 `adsmanager.facebook.com` 引导跳转时是否触发误报，以及 [net-rules.mjs](../extension/net-rules.mjs#L17) 收窄为 `resourceTypes: ['xmlhttprequest']` 后凭证拉取与 Graph 请求头是否工作正常；
  3. **历史只读报错定性**：采集工作台/诊断日志透出的脱敏字段（`operation · stage · HTTP status · code/subcode`），一次性定性测试像素 `1891046008583650` 此前在 `readShareEvidence` 读取失败的真实原因，以及各只读端点所需令牌类型（`EAAB` / `EAAG` / `EAAI`）。
- **Codex 合规变通方案（若实测发现不兼容）**：
  - *若 `adsmanager-graph` 拒绝 `Authorization: Bearer` + `credentials: 'omit'`*：**严禁**将 `access_token` 退回 URL 查询串（必须守住 P1-6）。优先改为受支持的非 URL 凭证传递方式（例如将参数放入受控 `POST` 表单体配合 `method=GET` 覆盖，或目标端实际接受的安全请求头/同站策略），并补充合成敏感标记（synthetic secret canary）测试，确保请求 URL、控制台与持久化副本中均零泄露；若 Browser Session 通道受限而官方 Graph OAuth `v24.0` 通道已验证可用，则在通道文档与配置说明中记录优先采用官方 Graph 通道。
  - *若 `sameOriginPageUrl` 因 Meta 合法跨子域跳转（如 `business.facebook.com`、`www.facebook.com` 与 `adsmanager.facebook.com` 之间）误判为登录失效*：严禁取消域名校验；改为严格受控的**白名单域名集合校验**，同时继续对匹配 `/^\/(?:login(?:\.php)?|checkpoint|two_step_verification)(?:\/|$)/i` 或对应 HTML `<form>` 的页面执行身份级熔断，并补齐合法跨子域与非法目标域的双边单测。

---

### `S3-02` · 补齐 `01–03` 真实业务正例取证

- **执行方**：获授权操作员在独立测试环境实测；Codex 负责归档结构校验与防重审查
- **取证要求**：严格按三张补证票据执行，**每次仅触发单次操作**并保存完整证据：
  1. **[01 · 跨 BM 分享](../.scratch/pixel-sharing/issues/01-share-permissions.md)**：先按「历史核对规则」核清测试像素 `1550661071458704` 与 `1891046008583650` 的当前真实关系（保留既有 `unknown` 组合防重记录），再通过官方/受支持测试渠道执行一次跨 BM 分享，记录写前状态、单次回执、写后回查（区分「待 B 接受」与「分享完成」）及核验时间；
  2. **[02 · 接受整份协议](../.scratch/pixel-sharing/issues/02-accept-agreement.md)**：在 B 端记录首次打开和接受前两次**未筛选的完整资产清单**（使用业务编号 `P1`）、整份协议接受的单次回执、以及接受后逐像素权限回查结果（权限证据不足时记为「已接受，待验证」）；
  3. **[03 · 分配广告账户](../.scratch/pixel-sharing/issues/03-account-assignment.md)**：确认 B 端具备全部所需投放权限、目标广告账户 `C1` 可用且 `P1 × C1` 尚未关联后，记录单次分配回执与写后 `P1 × C1`「已关联」回查结果。
- **归档与 Codex 校验**：
  - 将脱敏编号后的结果回填至 [prototype-write-contracts.json](../.scratch/pixel-sharing/prototype-write-contracts.json)（注明通道类型与核验时间，严禁含任何会话凭证或敏感日志）；
  - Codex 更新或新增校验测试，自动验证归档文件符合预期字段契约、不含敏感标记、且历史防重组合未被意外清除。

---

### `S3-03` · 解除 Browser Session 两项只读阻断

- **执行方**：Codex（严格基于 `S3-01` / `S3-02` 回传的脱敏实测样本开发）
- **背景**：当前 [session-contracts.json](../extension/config/session-contracts.json) 中，A 端 `readShareEvidence` 缺少独立待接受协议只读证据，B 端 `readReceiverPermissions` 已安全收口为 `strategy: "local"`（0 请求，保守返回 `READ_FAILED`）。因此 Browser Session 在真实模式下保守阻断写入（0 项入队）。
- **开发任务**：
  1. **补齐 A 端待接受协议只读契约**：更新 `extension/config/session-contracts.json` 与 `extension/meta-session-transport.mjs` 中 `readShareEvidence` 的读取逻辑，使工作台能基于真实接口证据区分「明确缺权限且无待接受协议（允许入队）」「已有待接受协议（标为待 B 接受并跳过）」「证据不全（保留权限待核验）」；
  2. **补齐 B 端逐像素权限与协议端点校准**：替换 `readReceiverPermissions` 的 `strategy: "local"` 占位为经实测验证的只读契约；同步对照 `S3-01` / `S3-02` 样本核准 `listPendingAgreements`、`listAgreementAssets` 与 `readAgreementStatus` 的端点路径、权限字段路径、归属检查与 `page_info.has_next_page` 分页归一化。
- **单端核验与规格审批**
  - **A 端主线**　V1 沿用“两端各自保留本地记录”。从 A 端独立核实同一来源 BM、目标 BM 和像素的待接受协议状态，并核验已授权官方 Graph 通道能否独立读取该证据。记录实际通道及核验时间。读取范围或结果不完整时，保留「待核验」并停发该项。
  - **跨端摘要备选**　只有 S3-01／S3-02 的实测证据足以确认平台客观上没有 A 端独立只读路径时，才可就跨端核验摘要单独提交规格变更申请。一次读取失败或一个账号无权读取，只能证明该次核验受限。启用摘要须另获规格审批。
  - *针对 B 端逐像素权限*：若平台不存在一次性返回指定 BM 对指定 `P1` 全部所需投放权限明细的单一接口，允许在 `meta-session-transport.mjs` 中使用**严格绑定同一账号 + 同一 `bmId` + 同一 `P1`** 的多段受支持只读查询组合判定；任一字段缺失、归属不符或分页未以 `has_next_page === false` 正常结束，必须继续保持保守状态（「权限待核验」或「已接受，待验证」）。

---

### `S3-04` · 全量离线回归与放行复核材料更新

- **执行方**：Codex
- **任务内容**：
  1. 为 `S3-01`–`S3-03` 新增或调整的所有逻辑补齐脱敏正例与反例单测，必须覆盖：
     - 请求 URL / 控制台 / 本地存储对合成敏感标记的零泄露；
     - 跨子域合法跳转与 `/login`、`/checkpoint` 拦截的边界测试；
     - 新只读契约的「明确具备」「明确缺少」「归属不符（协议/BM/像素 ID 不匹配）」「字段缺失与分页中断」四类反例。
  2. 执行全量离线回归并记录精确环境版本、用例数与退出码：
     ```powershell
     node --test "tests/*.test.mjs"
     node qa/chrome-smoke.mjs
     node qa/chrome-queue.mjs
     node qa/chrome-lookup.mjs
     node qa/chrome-share.mjs
     node qa/chrome-accept.mjs
     node qa/chrome-assign.mjs
     ```
     要求单元测试失败/跳过/取消均为 `0`，6 组 Chrome 157 验收观测窗口内外部 HTTP(S) 请求与脚本错误均为 `0`。
  3. 更新 [ANTIGRAVITY-V1-REVIEW.md](ANTIGRAVITY-V1-REVIEW.md)（或提交对应阶段 3 复核清单），汇总 `01–03` 实证索引、读写能力核验矩阵与剩余约束，提交审批放行评审。

---

## 三、实测采样与脱敏交接模板

操作员完成 `S3-01` 只读冒烟或 `S3-02` 单次正例后，按下方结构将**脱敏后的关键样本**交回 Codex，即可直接驱动代码与测试落地，避免猜测接口或接触敏感凭证：

```json
{
  "sampleId": "S3-01-readShareEvidence-01",
  "capturedAt": "2026-11-28T10:00:00+08:00",
  "channel": "browser-session | official-graph",
  "operation": "readShareEvidence | listPendingAgreements | readReceiverPermissions | ...",
  "endpointPathPattern": "/v16.0/{pixelId}/agencies",
  "tokenTypeUsed": "EAAB | EAAG | OAuth",
  "httpStatus": 200,
  "diagnostic": {
    "stage": "ok | response-error | http-error",
    "code": null,
    "subcode": null
  },
  "sanitizedIds": {
    "sourceBmId": "BM_A_SAMPLE",
    "targetBmId": "BM_B_SAMPLE",
    "pixelId": "P1_SAMPLE",
    "agreementId": "AGR_SAMPLE"
  },
  "pageInfo": {
    "hasNextPage": false,
    "hasEndCursor": false
  },
  "sanitizedPayloadExcerpt": {
    "data": [
      {
        "id": "BM_B_SAMPLE",
        "permitted_tasks": ["ADVERTISE", "ANALYZE"]
      }
    ]
  },
  "notes": "仅保留结构与权限字段；已移除所有 access_token、fb_dtsg、Cookie 及个人名称。"
}
```

> **脱敏铁律**：所有提交给 Codex 或写入仓库的样本必须先剥离真实 `access_token`、`fb_dtsg`、`lsd`、`jazoest`、`c_user` Cookie 与个人姓名，仅保留接口结构、脱敏或测试业务编号、分页字段及数值错误码。

---

## 四、阶段 3 退出与 V1 放行门槛（V2 保持冻结）

满足以下全部条件后，方可进入 **V1 真实批量写入放行评审**：

- [x] **`S3-00` 基线已锁定**：Stage 1+2 离线整改已提交至 `integration/pixel-v1`（基线 Commit：`ff2595abdbc572b3b2bf546eabc105212840ca4a`），`293 / 293` 单元测试与 6 组 Chrome 157 QA 全部通过。
- [x] **`S3-01` 边界已定性**：已通过真机 HAR 与只读冒烟完成边界定性（`callAdsGraph` 采用表单体传参 + `credentials: 'include'` 替代 Bearer 头；`sameOriginPageUrl` 与 `detectAuthPageIssue` 兼容同源/合法跨子域并拦截登录/安全验证跳转；`['xmlhttprequest']` DNR 与历史失败原因已核清，详见 [ADR-0005](adr/0005-browser-session-bizkit-dataset-semantics.md)）。
- [x] **`S3-02` 三票正例齐备**：`01–03` 均已在 Browser Session 通道完成单次真机正例闭环，脱敏写前/回执/写后证据归档为 `S3-LIVE-01-20261130`、`S3-LIVE-02-20261130` 与 `S3-LIVE-03-20261130`，未实测错误码映射诚实保留 `null`，历史 `unknown` 组合防重记录完整保留（详见 [prototype-write-contracts.json](../.scratch/pixel-sharing/prototype-write-contracts.json) 及三张补证票）。
- [x] **`S3-03` 单端只读与写入契约已核实**：按 [ADR-0005](adr/0005-browser-session-bizkit-dataset-semantics.md) 决策 A–D，A 端 `readShareEvidence` 接入 `28742733598710547` + `27883096114632444` 与同源合作伙伴页 `data-sjs` 三分区只读解析（`did_pass_policy === false` 在完整空命中时仅标 `uiPolicyBlocked: true`，不阻断入队），`sharePixel` 外置为 `BizKitSettingsAddPartnerToAssetMutation`（`27839253259098711`）；B 端 `listPendingAgreements` / `listAgreementAssets` / `readAgreementStatus` 与 `readReceiverPermissions` 等效权限核验接入 `28742733598710547` + `28652392467728708` + `27883096114632444`，`acceptAgreement` 保持 `NATIVE_ACCEPT_REQUIRED` 原生引导零写入；`readAssignmentRelation` 直连 `/{pixelId}/shared_accounts`。
- [x] **`S3-04` 回归全绿与审查收口**：全量单元测试、`tests/release-evidence.test.mjs` 脱敏归档校验测试、基于基线 `ff2595ab` 的双轴 `/code-review` 与 6 组 Chrome 157 QA 验收全部通过，外部请求与脚本错误均为 `0`。

**V2 边界冻结声明**：V1 已满足真实批量写入放行评审条件；在正式批准放行前，**公共主页管理员授权**与 **BM 成员邀请**继续保持冻结，不在本阶段顺带开发；V1 放行后再依据 [V1 阶段复盘与 V2 接入清单](V1-RETRO.md#v2-接入清单) 单独启动规格与授权依据评审。
