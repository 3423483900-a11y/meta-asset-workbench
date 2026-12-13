# 18 BM 管理工作台：增加资产（增加主页）双分支流程、双 ID 核对与 2FA 引导

Status: ready-for-agent
Blocked by: 17

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（用户故事 11–12、§2 状态模型、§4.3、§4.7、Out of Scope）
- 现网抓包契约：[DSH-1 BM 增加主页两条契约实测（脱敏）](../../bm-add-page/contracts.md)
- 前置任务：[10-bm-workbench-list-connect-and-invite.md](10-bm-workbench-list-connect-and-invite.md) · [11-bm-remove-auth-admin-and-ad-accounts.md](11-bm-remove-auth-admin-and-ad-accounts.md) · [17-bm-add-page-transport-and-dual-id.md](17-bm-add-page-transport-and-dual-id.md)

## 实施范围

### 1. 扩展 `extension/features/bm-management.contracts.json`

- 在 `fixture.reads` 新增 `resolveBmPage`；
- 在 `fixture.writes` 新增 `claimBmPage` 与 `requestBmPageAccess`。

### 2. 扩展 `extension/features/bm-fixtures.mjs`

- 新增脱敏合成主页目录与 `resolveBmPage`、`claimBmPage`、`requestBmPageAccess` 3 项 fixture handlers（状态持久化于 `bm.fixture.v1.*` 并由 `resetBmFixtureState()` 清理）：
  - `61500002001` / `32001`：未归属的 `PROFILE_PLUS_DELEGATE_PAGE`（双 ID 不同），可「获取归属权」并写后回查确认归属；
  - `61500002002` / `32002`：可「申请访问权限」，返回自动获批（`approved`）；
  - `61500002003` / `32003`：可「申请访问权限」，返回待审批（`pending_approval`）；
  - `61500002004` / `32004`：已归属 BM `20001`，写前核对自动跳过；
  - `61500002999`：双 ID 无法解析或错配样本，`resolveBmPage` 返回 `READ_FAILED`；
  - `61500002005` / `32005`：首次写入触发 `SECURITY_CHALLENGE`（2FA 熔断暂停），恢复后第二次写入成功；
  - `61500002006` / `32006`：首次写入返回 `RESULT_UNKNOWN`，用于验证恢复批次时先行回查；
  - `61500002007` / `32007`：`LEGACY_PAGE` 变体样本。
- **兼容性红线**：严禁修改 `extension/config/fixture.json` 及既有 BM 样本的 ID/数量，确保 `qa/chrome-smoke.mjs` 与 `qa/chrome-bm.mjs` 不受影响。

### 3. 扩展 `extension/features/bm-workbench.mjs`

- 导出常量与纯校验函数：
  - `BM_ADD_PAGE_MAX_ITEMS = 15`
  - `BM_ADD_PAGE_MODES = Object.freeze(['claim', 'request'])`
  - `BM_ADD_PAGE_MODE_LABELS`（`claim: '获取归属权'`、`request: '申请访问权限'`）
  - `BM_ADD_PAGE_PERMISSION_PRESETS`（含默认 `['ANALYZE', 'ADVERTISE']` 等可选项与说明）
  - `validateAddAssetSelection(selectedBusinesses)`（仅允许勾选恰好 1 个 BM）
  - `parseBmAddPageTargets(text)`（支持纯数字 ID、`https://(www.|m.|business.)?facebook.com/profile.php?id=<digits>`、`https://(www.|business.)?facebook.com/<digits>`，严格 HTTPS 域名白名单、去重与 `≤ 15` 上限拦截）
- 扩展 `createBmWorkbench`：
  - `reviewBmAddPages({ bmId, mode, rawInput, permissionKeys, signal })`：强制逐项调用 `resolveBmPage` 完成双 ID 互证；区分 `queued`（含 `profileId` + `pageInternalId` + `dualIdVerified: true` + `variant`）、`skipped`（已归属当前 BM）与 `blocked`（双 ID 失败 / 已被其他 BM 持有且在认领模式 / 无权认领），严禁未互证的原始 `profileId` 进入可执行清单。
  - `confirmBmAddPages(plan)`：入队 `bm_add_page` 串行批次（复用 `batch-queue.mjs` `QUEUE_POLICIES.bm_add_page`：`5–12 秒` 随机间隔、`≤ 15` 项、单 BM 作用域 `deriveBmContext(identity, bmId)`）；逐项 `beforeSubmit` 校验账号与 BM 未切换；遇 `SECURITY_CHALLENGE` 立即全局暂停并输出含原生 BM 设置页链接（`https://business.facebook.com/latest/settings/pages?business_id=${bmId}`）的引导文案；明确区分 `claimed` / `approved`（写后经 `resolveBmPage({ readback: true })` 回查）与 `pending_approval`（记为「已提交申请，待原主页方审批」）；遇 `RESULT_UNKNOWN` 保留「结果待核验」并在恢复 `verify` 阶段先行回查。
  - 扩展 `reattachPersistedQueues()` 同步回挂持久化的 `bm_add_page` 批次（含留白态 `hydrateOpsQueues` 启动自动回挂）。

### 4. 扩展 `extension/features/bm-management.mjs`

- 工具栏新增 `#bm-action-add-asset`（「增加资产」），仅在勾选恰好 1 个 BM 时启用（不影响 `#bm-action-connect` / `#bm-action-invite` / `#bm-action-remove-auth` 与 `.wb-empty-state`）。
- 实现「增加资产 → 增加主页」两步抽屉：
  - 明确标注 V2 首期仅支持公共主页（增加广告账户留待后续版本 V2.1）；
  - 模式切换按钮：`#bm-add-page-mode-claim`（「获取归属权」）与 `#bm-add-page-mode-request`（「申请访问权限」）；
  - 申请权限选择区（默认勾选「广告 + 成效分析」）；
  - 可折叠风险提示 `<details id="bm-add-page-risk-notice">`（提示双 ID 互证、敏感写可能触发 Meta 2FA 及需前往原生页手动完成验证）；
  - 目标输入框 `#bm-add-page-targets` 与步骤 1 按钮 `#bm-add-page-review`（「核对双 ID」）；
  - 步骤 2 核对清单（分列展示 `Profile ID`、`内部 Page ID`、主页名、变体、核对状态与说明）与确认按钮 `#bm-add-page-confirm`（「确认提交」，入队后关闭抽屉并展开 `#ops-drawer`）。
- **兼容性红线**：严禁修改 `extension/config/fixture.json`、`extension/meta-session-transport.mjs` 与 `qa/*`。

### 5. 新增单元测试 `tests/bm-add-page-workbench.test.mjs`

- 覆盖范围：
  1. `validateAddAssetSelection`（0 / 1 / 多选 BM 校验）；
  2. `parseBmAddPageTargets`（多种合法主页链接/ID、非法域名/非 HTTPS/缺 `id`、`> 15` 上限拦截、去重）；
  3. `reviewBmAddPages`（双 ID 互证展示、已归属跳过、双 ID 错配阻断、认领被他人持有阻断）；
  4. `confirmBmAddPages`（`5–12s` 队列策略、`claim` 写后回查、`request` 自动获批 vs 待审批区分、2FA `SECURITY_CHALLENGE` 熔断暂停含原生页引导、`RESULT_UNKNOWN` 恢复前先回查、`reattachPersistedQueues` 跨重开自动回挂、切号阻断）。

## 验收标准与门禁命令

- 在仓库根目录运行静态门禁与全量单元测试（沙盒内可运行）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`，3 项静态门禁 `PASS`（`findings: 0`），全量单元测试 `fail 0`、`skip 0`、`cancelled 0`。
- 交付时将变更文件清单与 `--unit-only` 实测摘要追加至本票末尾的 Comments 章节。

## Comments

- **实施完成（Wave 4 Step 2）**
  - **变更文件清单**：
    - `extension/features/bm-management.contracts.json`：在 `fixture.reads` 新增 `resolveBmPage`，在 `fixture.writes` 新增 `claimBmPage` 与 `requestBmPageAccess`。
    - `extension/features/bm-fixtures.mjs`：保留既有 BM / 邀请 / 成员 / 广告账户样本 ID 与数量不变，新增 `SAMPLE_BM_PAGES` 8 类脱敏合成主页样本（`61500002001`/`32001`、`61500002002`/`32002`、`61500002003`/`32003`、`61500002004`/`32004`、`61500002999`、`61500002005`/`32005`、`61500002006`/`32006`、`61500002007`/`32007`）及 `resolveBmPage`、`claimBmPage`、`requestBmPageAccess` 夹具处理器，状态存于 `bm.fixture.v1.*` 并由 `resetBmFixtureState()` 统一清理。
    - `extension/features/bm-workbench.mjs`：导出 `BM_ADD_PAGE_MAX_ITEMS`（15）、`BM_ADD_PAGE_MODES`、`BM_ADD_PAGE_MODE_LABELS`、`BM_ADD_PAGE_PERMISSION_PRESETS`、`validateAddAssetSelection`、`parseBmAddPageTargets`；新增 `ensureAddPageQueue`（复用 `bm_add_page` 5–12s、`≤ 15` 串行队列）、`reviewBmAddPages`（强制逐项 `resolveBmPage` 双 ID 五项互证）、`confirmBmAddPages`（阻断未互证 `profileId` 入队、区分 `claimed`/`approved` 写后 `resolveBmPage({ readback: true })` 回查与 `pending_approval` 待审批、`SECURITY_CHALLENGE` 暂停附原生设置页引导、`RESULT_UNKNOWN` 恢复前先回查及切号阻断），并在 `reattachPersistedQueues()` 支持 `bm_add_page` 重开自动回挂且保持默认留白。
    - `extension/features/bm-management.mjs`：工具栏新增 `#bm-action-add-asset`（「增加资产」，仅单选 1 个 BM 时启用）；新增「增加资产（增加主页）」两步抽屉（标明 V2 首期仅支持公共主页、提供 `#bm-add-page-mode-claim` / `#bm-add-page-mode-request` 切换、申请权限预设选择且默认「广告 + 成效分析」、可折叠风险提示 `<details id="bm-add-page-risk-notice">`、`#bm-add-page-targets`、`#bm-add-page-review`、分列展示 `Profile ID` 与 `内部 Page ID` 的核对清单及 `#bm-add-page-confirm`）。
    - `tests/bm-workbench.test.mjs`：更新留白态断言以验证 `#bm-action-add-asset` 初始禁用。
    - `tests/bm-add-page-workbench.test.mjs`：新增单元测试覆盖 `validateAddAssetSelection`、`parseBmAddPageTargets`、8 类合成主页夹具与既有夹具非回归、`reviewBmAddPages` 双 ID 互证与阻断、`confirmBmAddPages` 5–12s 串行/回查/`pending_approval`/2FA 暂停与恢复/`RESULT_UNKNOWN` 先回查/跨重开回挂/切号阻断及 UI 抽屉交互。
  - **门禁实测摘要**（`node scripts/check.mjs --unit-only`）：
    - 退出码：`0`（总耗时 `1480 ms`，失败项 `0`）
    - `[PASS] doc_id 零硬编码扫描`（`100 ms`, `findings: 0`）
    - `[PASS] 契约漂移扫描`（`2 ms`, `findings: 0`）
    - `[PASS] 脱敏泄漏扫描`（`61 ms`, `findings: 0`）
    - `[PASS] 全量单元测试`（`1259 ms`：`tests 413`, `pass 413`, `fail 0`, `cancelled 0`, `skipped 0`）
