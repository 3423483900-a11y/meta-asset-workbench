# 29 Wave 7 P1 全链路响应提速与实时进度反馈

Status: ready-for-agent
Blocked by: 28

## 背景与上游依据

- 本票对应实机问题 ⑧（从启动核验到各模块拉取/预检响应偏慢）及 [Wave 7 实机只读诊断报告](../wave7-live-diagnosis.md)。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [ADR-0003](../../../docs/adr/0003-serial-queue.md) · [ADR-0006](../../../docs/adr/0006-v2-shell-and-multi-scope-serial-queue.md)。
- **安全红线**：本票**仅优化只读链路与阶段进度提示**，严禁缩短或绕过任何高敏写队列（`share` / `assign` `2–5s`、`bm_invite` / `bm_remove_member` / `bm_add_page` / `page_auth` `5–12s`）的防风控串行间隔与全局熔断门禁。

---

## 实施范围

### 1. 移除 `/me/businesses` 无用重字段，加速启动核验与 BM 列表拉取

- `extension/meta-session-transport.mjs` `fetchVisibleBusinesses`（L404）与 `extension/transports/bm-session-transport.mjs` `handleListBusinesses`（L1046）：
  - 当前 `fields` 携带了 `partner_relationships.limit(100){id}`（重型嵌套图边查询），但返回映射完全未消费该字段；
  - 统一精简为：`name,id,verification_status,sharing_eligibility_status,permitted_roles`，保留完整分页游标与去重校验。

### 2. 消除像素更新 $O(B \times P^2)$ 重复请求风暴

- **问题根因**：当前 `pixel-workbench.mjs` 对所有关联 BM（如 16 个 BM）串行执行；且单 BM 内对每颗像素串行调用 `readReceiverPermissions`，每次又重拉整份 `collectBizDatasets`（7 颗像素即重复拉 8 次全量数据集）。
- **修改要求**：
  1. `extension/meta-session-transport.mjs`：
     - 在 `createMetaSessionTransport` 内新增**短时作用域内存缓存与并发去重（inflight dedup）**（TTL `30s`，键严格包含 `accountId + revision + bmId`）：
       - `collectBizDatasets`：同账号、同 `sessionRevision`、同 BM 在短时间窗口内复用已完整拉取且无冲突的 `collected` 结果；
       - `verifyDatasetBanner`：按 `accountId + revision + bmId + objId` 缓存已互证通过的 `objId → pixelId` 映射；
       - 任何 `onAuthFailure()`、身份/revision 变更、写操作成功（`sharePixel` / `assignPixel` / `acceptAgreement`）或超过 TTL 时立即清空对应缓存（确保写后回查永远走最新现网状态，绝不读脏缓存）。
     - 在 `readReceiverPermissions` 与 `listPendingAgreements` 内部需要多次调用 `verifyDatasetBanner` 时，使用受控并发（上限 `3`），遇到 `globalStops` 立即中止其余未发请求。
  2. `extension/features/pixel-workbench.mjs` `updatePixels`（L464–L604）：
     - 将跨 BM 串行 `for (const bmId of targetBmIds)` 改造为**受控并发工作池（并发度上限 `3`）**；
     - 按固定顺序汇总 `bmReports` 与 `collectedPixels`（不因网络返回快慢导致列表顺序抖动）；
     - 任一任务触发全局停发错误（`LOGIN_REQUIRED` / `AUTH_EXPIRED` / `SECURITY_CHALLENGE` / `RATE_LIMITED` / `IDENTITY_UNVERIFIED`）或 `signal?.aborted` 时，立即停止派发新 BM 并收口返回；
     - 在每个 BM 完成时实时更新 `state.statusMessage`（如 `正在拉取跨 BM 像素（已完成 X / Y 个 BM）…`）并 `notify()`。

### 3. 补齐各核心链路实时阶段进度提示与 Modern Web Guidance 响应规范

- **Modern Web Guidance 前端响应与调度规范**（若执行环境具备 `npx.cmd` 与外网，可先运行 `npx.cmd -y modern-web-guidance@latest retrieve "break-up-long-tasks,deprioritize-background-fetches,progress"` 核对完整条目；否则直接按以下已提取规范实施）：
  1. **`break-up-long-tasks`（主线程长任务让出 · INP 优化）**：在 `pixel-workbench.mjs` / `page-workbench.mjs` 处理跨 BM 大批量像素/主页归一化或集中通知刷新时，若同步处理接近 `50ms` 帧预算，使用 `scheduler.yield()`（带 `setTimeout(0)` 轻量兜底）主动让出主线程，避免点击/输入响应卡顿。
  2. **`deprioritize-background-fetches`（后台异步回填降优先级）**：对 `updatePages()` 首屏渲染后触发的非阻塞后台增强查询（如 `readPageAdsEligibility`），在 `fetchImpl` 支持 `RequestInit.priority` 时传 `priority: 'low'`，避免后台补全抢占用户主动操作带宽。
  3. **`progress`（结构化零抖动进度）**：`verify()`、`updateBusinesses()`、`updatePages()`、`updatePixels()`（`已完成 X / Y 个 BM`）与 `page_auth` 子步骤状态统一透出结构化进度信息（`completed`、`total`、`stageLabel`），并配合 `aria-live="polite"` 输出稳定阶段文案，严禁触发布局跳动（CLS = 0）。
- `extension/workbench.mjs`：在身份核验期间向状态区/按钮提示当前核验阶段（`正在读取登录态与关联 BM…`）。
- `extension/features/bm-workbench.mjs`、`extension/features/page-workbench.mjs`：拉取 BM / 主页列表分页过程中按页更新进度文案；在 `page_auth` 队列执行器中将当前子步骤进度（`正在切换主页身份…` → `正在本地重验密码…` → `正在提交主页授权…`）透传至队列项状态提示（严格保持原有 5–12 秒防风控间隔与单批 `≤ 15` 项上限不变）。

### 4. 新增性能与并发边界回归单测 `tests/wave7-p1-performance.test.mjs`

- 按 `/tdd` 红绿重构验证：
  1. `fetchVisibleBusinesses` 与 `listBusinesses` 请求参数不再包含 `partner_relationships`；
  2. 同 BM 7 颗像素连续执行 `readReceiverPermissions` 时，`BizKitSettingsBusinessAssetsListPaginationQuery` 仅请求 **1 次**（不再是 8 次），且写入后（`sharePixel`/`assignPixel`）缓存自动失效；
  3. `updatePixels` 并发度严格 `≤ 3`，结果顺序与输入 BM 顺序一致，全局停发或 `AbortSignal` 立即停止派发剩余 BM；
  4. 写队列 2–5s / 5–12s 节流间隔未受任何削弱。

---

## 兼容性与安全红线

- 严禁修改 `extension/ui/`、`extension/shell.css` 布局样式及 `qa/chrome-*.mjs`（留待 `#30`）。
- 严禁修改 `extension/batch-queue.mjs` 中的 `QUEUE_POLICIES` 防风控间隔与单批上限。
- 缓存必须纯内存、绑定 `accountId + revision`，禁止落盘至 `localStorage` / `chrome.storage`，写后或切号必须立即失效。

## 验收标准与门禁命令

- 运行轻量门禁（标准沙盒即可）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`：5 类静态门禁 `findings: 0`，全量单元测试（含新增 `tests/wave7-p1-performance.test.mjs`）`fail 0` / `skip 0` / `cancelled 0`。
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节（禁止重复 `## Comments` 标题），并以 **Markdown** 输出交付报告。

## Comments


### 2026-12-03 实施与验收摘要

- **变更文件清单**：
  - 新增：`extension/task-scheduler.mjs`（`yieldToMain`、`createBudgetYielder`、`runWithConcurrency`）
  - 新增：`tests/wave7-p1-performance.test.mjs`（6 组 TDD 回归测试）
  - 修改：`extension/meta-session-transport.mjs`（移除 `partner_relationships.limit(100){id}`；新增 30s 纯内存 `datasetCache` / `bannerCache` 与 `inflight` 去重、写后/切号/TTL/`onAuthFailure` 立即失效、`verifyDatasetBanner` 受控并发 ≤ 3 与 `globalStops` 熔断）
  - 修改：`extension/transports/bm-session-transport.mjs`（移除 `partner_relationships.limit(100){id}`；`handleListBusinesses` 透传分页进度）
  - 修改：`extension/transports/page-session-transport.mjs`（`handleListPages` 透传分页进度；`handleReadPageAdsEligibility` 后台回填默认 `priority: 'low'`）
  - 修改：`extension/environment.mjs`、`extension/contract-adapter.mjs`、`extension/session.mjs`（透传可选 `now` 与 `onProgress`）
  - 修改：`extension/features/pixel-workbench.mjs`（`updatePixels` 跨 BM 受控并发 ≤ 3、输出顺序稳定、`已完成 X / Y 个 BM` 实时进度与长任务让出）
  - 修改：`extension/features/bm-workbench.mjs`、`extension/features/page-workbench.mjs`、`extension/workbench.mjs`（补齐核验阶段、分页进度、`page_auth` 子步骤进度、`priority: 'low'` 后台回填及长任务让出）
- **门禁实测**：`node scripts/check.mjs --unit-only` 退出码 `0`（5 类静态门禁 `findings: 0`，全量单元测试 `459 / 459` 通过，`fail 0` / `skip 0` / `cancelled 0`）。
