# 32 Wave 8 UI 细节清理、移除「认证状态」列与全量 QA 闭环

Status: ready-for-agent
Blocked by: 31

## 背景与上游依据

- 本票对应实机图 4（BM 管理「认证状态」多余且露出英文 `rejected`）、图 6（BM 增加主页核对抽屉底部渲染字面量 `null`）、图 3（主页广告权限文案确认）以及 `#31` 审批移除态在 UI 层的禁用与提示。
- **已锁定用户决策**：BM 管理「企业认证 / 认证状态」列暂时不需要，直接移除；主页「投放资格」列保留展示并完全剔除速推帖子概念。

---

## 实施范围

### 1. 修复字面量 `null` 渲染缺陷（`extension/features/bm-management.mjs` + 三页全量排查）

- `extension/features/bm-management.mjs` `renderReviewStep`（L1067–L1087）：
  - `invalidSection` 为 `null` 时传给 `drawer.body.replaceChildren(...)` 会在页面底部直接渲染文本 `"null"`；
  - 改为仅传入非空节点（如 `.filter(Boolean)`），彻底消除 `"null"` 字面量。
- 顺带排查 `extension/features/bm-management.mjs`、`extension/features/page-management.mjs`、`extension/features/pixel-management.mjs` 中所有 `.replaceChildren(...)` 调用，确保不存在可空节点直接传入。

### 2. 移除 BM「认证状态」列并支持「审批移除中」状态（`extension/features/bm-management.mjs`）

- 移除 BM 主列表的 `认证状态` 表头与单元格（仅保留 `[selectAllCheckbox, 'BM 名称', 'BM ID', '可用角色']`），清理无用的 `verificationBadgeClass` / `verificationLabel` 辅助函数。
- 在 `openRemoveAuthDrawer` 人员列表中：若成员 `hasAdminRemovalUnderIntegrityReview === true`，显示清晰徽章 `审批移除中` 并禁用复选框，避免操作员重复发起审批请求。

### 3. 主页「投放资格 / 广告权限」列名与徽章对齐（`extension/features/page-management.mjs`）

- 保留主页列表最右侧广告状态列，确认所有状态文案与 `title` 仅围绕 **Ads Manager 广告权限与投放受限状态**（`可投放` / `投放受限` / `未发布` / `无广告权限` / `状态未知`），绝不出现速推帖子提示。

### 4. 回归单测与全量门禁适配

- 同步 `qa/chrome-bm.mjs`、`tests/bm-workbench.test.mjs` 等受 BM 表格列数变化影响的断言，并新增 `tests/wave8-ui-fixes.test.mjs` 验证：
  1. BM 列表仅展示 4 列且无 `认证状态` / `rejected`；
  2. `bm-management` 增加主页核对清单（`invalid` 为空时）绝不渲染字面量 `"null"`；
  3. 处于 `hasAdminRemovalUnderIntegrityReview` 审批中的成员在「删除管理员」列表中禁用勾选并标注 `审批移除中`。

---

## 兼容性与安全红线

- 严禁修改 `extension/transports/*`、`extension/meta-session-transport.mjs`、`extension/session-provider.mjs`、`extension/contract-adapter.mjs`、`extension/config/*`、`extension/batch-queue.mjs`、`extension/features/*-workbench.mjs`（归属 `#31` 范围，保证双对话并行零冲突）。
- 严禁放宽任何 Chrome QA 的 `HTTP(S) 请求 0，脚本错误 0` 与安全边界断言。

## 验收标准与门禁命令

- 本票涉及 `extension/features/*-management.mjs` 与 `qa/`，须执行**全量门禁**（`BypassSandbox: true`）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
- 退出码必须为 `0`：5 类静态门禁 `findings: 0` + 全量单元测试 `fail 0` / `skip 0` / `cancelled 0` + 9 组 Chrome QA 全通过且每组输出 `HTTP(S) 请求 0，脚本错误 0`。
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节下（禁止重复 `## Comments` 标题），并以 **Markdown** 输出交付报告。

## Comments

### 交付记录（Wave 8 UI 清理、移除「认证状态」列与全量 QA 闭环）

- **变更文件清单**：
  - `extension/features/bm-management.mjs`：
    1. 修复 `openAddAssetDrawer -> renderReviewStep`、`openConnectDrawer -> renderReviewStep`、`openRemoveAuthDrawer -> renderSelectStep` 中 `.replaceChildren(...)` 传入可空节点（`invalidSection` / `incompleteBanner`）导致底部渲染字面量 `"null"` 的缺陷（统一 `.filter(Boolean)`）；
    2. 移除 BM 主列表「认证状态」列，仅保留 4 列（勾选框、`BM 名称`、`BM ID`、`可用角色`），清理死代码 `verificationBadgeClass` / `verificationLabel`；
    3. 导出 `openRemoveAuthDrawer`，对 `hasAdminRemovalUnderIntegrityReview === true` 成员显示 `审批移除中` 徽章并禁用复选框（含 `loadTabData`、`renderSelectStep` 及 `onchange` 防护）。
  - `extension/features/pixel-management.mjs`：排查全部 `.replaceChildren(...)` 调用，修复 `openLookupDrawer -> renderAssetLookupTab` 中 `res.items` 或 `pageDetails` 为空时直传 `null` 的问题（改为 `.filter(Boolean)`）。
  - `extension/features/page-management.mjs`：保留最右侧「投放资格」列，收紧 `eligibilityLabel` 对未知状态回退为 `状态未知`，新增 `eligibilityTitle` 确保徽章文案与 `title` 仅围绕 Ads Manager 广告权限与受限状态、绝不出现「速推」字样。
  - `qa/chrome-bm.mjs`、`qa/chrome-bm-add-page.mjs`、`tests/bm-workbench.test.mjs`：同步 BM 主列表 4 列表头与单元格断言，并新增抽屉 `.flow-drawer-body` 无字面量 `null` 节点校验。
  - `tests/wave8-ui-fixes.test.mjs`：新增严格 DOM `replaceChildren` 回归测试，覆盖 BM 4 列表格、三页抽屉无字面量 `"null"`、`hasAdminRemovalUnderIntegrityReview` 成员 `审批移除中` 禁选及主页「投放资格」无「速推」校验。
- **门禁实测摘要**：
  - 全量门禁 `node scripts/check.mjs`（`BypassSandbox: true`）退出码 `0`（总耗时 `74436 ms`，失败项 `0`）：
    - 5 类静态门禁全部 `PASS`（`findings: 0`）；
    - 全量单元测试 `463/463` 通过（`fail 0` / `skip 0` / `cancelled 0`）；
    - 9 组隔离 Chrome QA（`chrome-smoke` / `chrome-queue` / `chrome-lookup` / `chrome-share` / `chrome-accept` / `chrome-assign` / `chrome-bm` / `chrome-page` / `chrome-bm-add-page`）全部 `PASS`，每组均输出 `HTTP(S) 请求 0，脚本错误 0`。
