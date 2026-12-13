# 36 Wave 9A 双轴审校硬缺陷清零、主页视角无感兼容与自动切回个人号

Status: ready-for-agent
Blocked by: 35

## 背景与上游依据

- 本票合并两项来源：
  1. **Wave 7–8.7 双轴 `/code-review`（Standards + Spec）发现的全部真实硬缺陷与边缘瑕疵**；
  2. **用户确认的问题 1 体验优化**：发起主页授权时无论浏览器停留在个人号还是任意主页视角都可直接预览/提交，且整批完成/放弃后自动切回个人主号（遇 2FA 暂停时保留主页视角）。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md) · [领域工程验收规则](../../../docs/agents/domain.md#工程验收规则) · [ADR-0004](../../../docs/adr/0004-browser-session-transport.md) · [ADR-0005](../../../docs/adr/0005-browser-session-bizkit-dataset-semantics.md) · [ADR-0007](../../../docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md)。

---

## 实施范围

### 板块 A：双轴 `/code-review` 硬缺陷清零（7 项）

1. **`handleReadSelfBusinessUsers` 会话切换复核（`extension/transports/bm-session-transport.mjs` L1216–1226, L1302–1308）**：
   - `selfBusinessUsersInflight` 合并等待返回 `shared.data` 前，强制复检 `signal?.aborted || revision() !== bound.revision` 及 `beforeSend?.({ accountId: bound.accountId, bmId: context.bmId })`，不匹配时返回 `IDENTITY_UNVERIFIED` 或 stop；
   - 主任务返回前（L1302–1308）若 `revision() !== bound.revision || signal?.aborted`，返回 `failure('IDENTITY_UNVERIFIED', '操作环境已切换')`，严禁返回旧身份数据。
2. **`ensureRemoveMemberQueue` 队列层自身保护补齐（`extension/features/bm-workbench.mjs` L1481–1500）**：
   - 将 `beforeSubmit` 改为 `async`（`batch-queue.mjs` 已支持 `await beforeSubmit`），在 `beforeSubmit` 与 `submit` 中均通过 `resolveSelfContext(scope, execCtx.bmId, sessionSignal)` 注入 `selfBusinessUserId` / `selfBusinessUserEmail` / `selfBusinessUserName` 后再调用 `classifyBmRemovablePerson`；若 `resolveSelfContext` 返回 `GLOBAL_STOP_CODES` 阻断，直接返回该阻断结果，确保恢复持久化批次在 `BusinessUser.id !== c_user` 且姓名不同时依然触发 `SELF_REMOVAL_BLOCKED`。
3. **`isInvitationCancellable` 三态保留（`extension/transports/bm-session-transport.mjs` L432–437）**：
   - 从 `actionsCol.is_invitation_cancellable`、`statusCol.is_invitation_cancellable`、`node.is_invitation_cancellable` 按序取首个 `typeof v === 'boolean'` 的值；均缺失时返回 `null`（而非 `Boolean(...)` 强转为 `false`），避免缺字段待处理邀请被误拦截为 `INVITE_NOT_CANCELLABLE`。
4. **`listBmPeopleAndInvites` 作用域 `node.id` 严格 fail-closed（`extension/transports/bm-session-transport.mjs` L1403, L1542）**：
   - 首页 `!isNumericId(firstNode?.id) || firstNode.id !== bmId` 返回 `scope-mismatch` `READ_FAILED`；
   - 续页 `!isNumericId(node?.id) || node.id !== bmId || !isPlainObject(conn) || !Array.isArray(conn.edges)` 标记 `complete = false` / `invalid-paging-response`（同步核对并补齐既有单测夹具中遗漏的 `node.id`）。
5. **`callBizGraphql` 异常隔离 & `readPageAdsEligibility` 逐 BM 精准兜底（`extension/transports/page-session-transport.mjs` L693–695, L959–1050 + `extension/features/page-workbench.mjs` L1243–1255, L1394–1402）**：
   - `callBizGraphql` 中 `fetchImpl(...)` 增加 `try/catch`：若 `signal?.aborted` 返回 `IDENTITY_UNVERIFIED`，否则通过 `normalizeTransportFailure({ operation, stage: 'network-exception', method: 'POST', error })` 返回失败结果，保证单个 BM 异常计入 `partialFailures` 而不拖垮 `Promise.all` 与已拿到的 `userData`；
   - `page-workbench.mjs` 向 `readPageAdsEligibility` 传入 `pageIdsByBm`（按 `ownerBmId` 汇总的主页 `pageInternalId` 数组）；`handleReadPageAdsEligibility` 仅当某 `bmId` 下所有目标 `pageInternalId` 均已被 `userData.pages_can_administer` 覆盖时才跳过该 BM 的 `AccountQualityBusinessAdvertisingIssuesQuery`（未传 `pageIdsByBm` 时保守对未完全确认的 BM 补查）。
6. **`meta-session-transport.mjs` 缓存写回竞态修补（`extension/meta-session-transport.mjs` L2156–2176, L2233–2248，仅定向修补此安全漏洞）**：
   - 在 `collectBizDatasets` 与 `verifyDatasetBanner` 将结果写入 `datasetCache` / `bannerCache` 前，必须同时验证当前 `work === datasetInflight.get(cacheKey)`（或 `bannerInflight.get(bannerKey)`）且 `!(await identityError(signal))`，防止写后或鉴权失效后在途旧请求重新回填 30s 过期缓存。
7. **两处 UI 边缘缺陷修复**：
   - `extension/features/page-management.mjs`（L266–276）：`clearRememberedBtn` 回调中先执行 `syncBulkInputs()`，再设置 `alertEl.textContent` 与 `setAlertTone(alertEl, res.ok ? '' : 'error')`，确保 `CONFIG_UNAVAILABLE` 告警不被清空；
   - `extension/shell.css`（L820–828）：`@media (prefers-reduced-motion: reduce)` 移除全局 `transform: none !important;`，保留 `transition-duration` 与 `animation-duration` 降为 `0.01ms`，防止破坏 `.ops-ear-tab` 等定位。

---

### 板块 B：问题 1 主页视角无感兼容与自动切回个人主号

1. **`resolvePageTargetUser` 兼容任意当前活跃主页/个人视角（`extension/transports/page-session-transport.mjs` L1254–1272）**：
   - 按浏览器真实 `activeProfileId` 自动设置 `av` / `__user`：`const resolvedAv = isNumericId(activeProfileId) ? activeProfileId : undefined;`（不再要求当前必须停在个人号或目标主页，避免跨主页预览冲突）。
2. **`handleSwitchPageProfile` 支持受控切回个人主号（`extension/transports/page-session-transport.mjs` L1362–1455）**：
   - 当 `input?.restorePersonal === true` 时：
     - 严格校验 `profileId === (bound?.accountId || context?.accountId)`（禁止借 `restorePersonal` 切往其他非本人 ID），允许省略 `pageInternalId`；
     - 发出 `CometProfileSwitchMutation`（`variables: { profile_id: profileId }`），回执确认 `switchedId === profileId`（或兼容字段命中）后，将 `activeProfileState` 置为 `null` 并设置 `dtsgNeedsRefresh = true`。
3. **`ensureAuthQueue` 批次终态自动切回个人主号（`extension/features/page-workbench.mjs` L1162–1186）**：
   - 记录本会话是否通过 `switchPageProfile` 切入过主页（`switchedToPageProfile = true`）；
   - 当 `page_auth` 批次从 `running`/`paused` 进入终态（`finished` 或 `abandoned`）、当前无其他 `running` 批次、会话未中止、且该批次**非因 `SECURITY_CHALLENGE`（`2136001`）暂停**时，自动执行一次 best-effort `switchPageProfile({ profileId: scope.context.accountId, restorePersonal: true })` 切回个人主号并复位标记（失败不改写批次终态）。

---

### 板块 C：文档同步、回归测试与全量门禁

- 修订 `docs/adr/0005-browser-session-bizkit-dataset-semantics.md` 决策 B §3，正式记录 `28742733598710547` 缺失 `owning_business` 字段时的等效放行边界；
- 更新 `docs/agents/local-env.md` 中的静态门禁数量（`5` 类）与 Chrome QA 数量（`9` 组）；
- 新增 `tests/wave9a-review-and-profile-ux.test.mjs`，覆盖板块 A 全部 7 项修复与板块 B 的任意视角预览 + 终态自动切回个人主号 + 2FA 暂停保留主页视角；
- 验收门禁：
  1. `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
  2. `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`（`BypassSandbox: true`）
  - 退出码必须为 `0`（5 类静态 `findings: 0` + 全量单测 `fail 0 / skip 0 / cancelled 0` + `9/9` Chrome QA 全绿）。

---

## 兼容性与安全红线

- **严禁修改**：`extension/session-provider.mjs`、`extension/session.mjs`、`extension/config/session-contracts.json`、`extension/contract-adapter.mjs`、高敏写队列 `5–12s` 间隔与 `≤ 15` 上限、以及任何广告账户写逻辑；`extension/meta-session-transport.mjs` 仅限第 6 项缓存写回竞态定向修补。
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节下（禁止重复 `## Comments` 标题），并以 **Markdown** 输出交付报告。

## Comments

### 交付记录（Wave 9A 双轴审校硬缺陷清零、主页视角无感兼容与自动切回个人号）

- **变更文件清单**：
  - `extension/transports/bm-session-transport.mjs`：
    1. `normalizeBmPersonEdge` 将 `isInvitationCancellable` 保留为 `boolean | null` 三态；
    2. `handleReadSelfBusinessUsers` 在 `selfBusinessUsersInflight` 等待后复检 `signal?.aborted`、`revision()` 与 `beforeSend`，并在主任务返回前复检 `revision()` / `signal?.aborted`；
    3. `handleListBmPeopleAndInvites` 首页与续页均严格校检 `isNumericId(node?.id) && node.id === bmId`，缺失或不匹配时 fail-closed。
  - `extension/features/bm-workbench.mjs`：
    1. `isCurrentAccountMember` 兼容持久化条目 `memberRowId` 与非邀请 `targetId`；
    2. `ensureRemoveMemberQueue` 的 `beforeSubmit` 改为 `async`，在 `beforeSubmit` 与 `submit` 均先通过 `resolveSelfContext` 注入 `selfBusinessUserId` / `selfBusinessUserEmail` / `selfBusinessUserName` 后再调用 `classifyBmRemovablePerson`。
  - `extension/transports/page-session-transport.mjs`：
    1. `callBizGraphql` 为 `fetchImpl` 增加 `try/catch` 异常归一化，隔离单 BM 异常进 `partialFailures`；
    2. `handleReadPageAdsEligibility` 支持按 `pageIdsByBm` 精确判断是否所有目标主页均已被 `userData.pages_can_administer` 覆盖后再跳过 BM 级补查；
    3. `handleResolvePageTargetUser` 按真实 `activeProfileId` 自动设置 `av` / `__user`；
    4. `handleSwitchPageProfile` 支持 `input?.restorePersonal === true`（严格校验 `profileId === accountId`，允许省略 `pageInternalId`，回执确认后清空 `activeProfileState.profileId` 并置 `dtsgNeedsRefresh = true`）。
  - `extension/features/page-workbench.mjs`：
    1. `updatePages` 与 `enrichPageAdsEligibility` 按 `ownerBmId` 汇总并透传 `pageIdsByBm`；
    2. `ensureAuthQueue` 在批次进入终态（`finished` / `abandoned`）且非因 `SECURITY_CHALLENGE`（`2136001`）暂停、无其他 `running` 批次时，若曾切换过主页则 best-effort 自动切回个人主号。
  - `extension/meta-session-transport.mjs`：仅定向修补 `collectBizDatasets` 与 `verifyDatasetBanner` 缓存写回竞态（写缓存前校验 `inflight.get(key) === work` 且 `!(await identityError(signal))`）。
  - `extension/features/page-management.mjs` & `extension/shell.css`：`clearRememberedBtn` 先 `syncBulkInputs()` 再设置 `error` 告警文案；`@media (prefers-reduced-motion: reduce)` 移除 `transform: none !important;`。
  - `docs/adr/0005-browser-session-bizkit-dataset-semantics.md` & `docs/agents/local-env.md`：同步决策 B §3（`owning_business` 缺失边界）与 5 类静态 / 9 组 QA 文档。
  - `tests/wave9a-review-and-profile-ux.test.mjs` & 既有测试对齐（`tests/wave8-live-protocol-fixes.test.mjs`、`tests/page-workbench.test.mjs`、`tests/v2-code-review-fixes.test.mjs`、`tests/page-live-unlock-contracts.test.mjs`）。
- **门禁实测摘要**：
  - 轻量门禁 `node scripts/check.mjs --unit-only`：退出码 `0`（总耗时 `1776 ms`，失败项 `0`），5 类静态门禁 `findings: 0`，全量单元测试 `485/485` 通过（`fail 0 / skip 0 / cancelled 0`）。
  - 全量门禁 `node scripts/check.mjs`（`BypassSandbox: true`）：退出码 `0`（总耗时 `83810 ms`，失败项 `0`），5 类静态门禁 `findings: 0`（`288 ms`），全量单元测试 `PASS`（`1290 ms`），`9/9` Chrome 隔离 QA 全部 `PASS` 且均输出 `HTTP(S) 请求 0，脚本错误 0`。
