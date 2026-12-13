# 02 2136001 只读隔离、脱敏报错、无缝验码与授权权限极简

Status: ready-for-agent

## 范围与目标

1. **`2136001` 只读不连坐**：修改 `extension/session.mjs` 与相关停止位判断，使 `SECURITY_CHALLENGE`（`2136001`）仅暂停写提交与待发批次，**严禁**阻断 `listBusinesses`、`listPages`、`listPixels`、`listBmPeopleAndInvites`、`listBmAdAccounts` 等只读查询；仅 `AUTH_EXPIRED` 与 `LOGIN_REQUIRED` 阻断全量读写。
2. **UI 报错彻底去协议化 & 无缝验码**：
   - 面向用户的报错文案剔除 `(operation · stage · HTTP 200 · 2136001)` 等工程技术后缀（保留 `.diagnostic` 与 `session-diagnostics.mjs` 白名单诊断记录）；
   - 当写操作触发 `2136001` 且存在纯内存 `challengeId` 时，直接在当前操作流程内平滑打开验证码核验，去掉正常流程中的「前往 Meta 原生页」引导文案。
3. **授权权限极简收口**：
   - **BM 增加主页**（`bm-management.mjs` / `bm-workbench.mjs`）：砍掉 4 张嵌套权限大卡片及 `PROFILE_PLUS_DELEGATE_PAGE` 英文枚举，仅保留平级的 **`获取归属权`** 与 **`申请访问权限`** 两选一（选中「申请访问权限」自动按主页变体匹配完整可用任务集）；
   - **BM 成员邀请**：角色文案改为纯中文 **`基本权限（普通成员）`** 与 **`完全控制（管理员）`**；
   - **主页个人批量授权**：将松散三步卡片压缩为单屏紧凑表单。
4. 同步更新受影响单元测试并新增 `tests/v21-seamless-2fa-and-permissions.test.mjs`。

## 验收命令

- `node scripts/check.mjs --unit-only` 退出码 `0`

## Comments

- **2026-12-08（Wave 1 · Protocol & 2FA Engineer）**：已完成 `#02` 实施与验证：
  - **只读隔离**：在 `extension/contract-adapter.mjs` 导出 `READ_ONLY_OPERATIONS`，并在 `extension/session.mjs` `_filterStopForOperation` 中豁免只读查询的 `SECURITY_CHALLENGE` 拦截，确保 `2136001` 仅暂停写操作与待发批次，不阻断 `listBusinesses`、`listPages`、`listPixels`、`listBmPeopleAndInvites`、`listBmAdAccounts` 等只读查询；`AUTH_EXPIRED` 与 `LOGIN_REQUIRED` 仍阻断全量读写。
  - **报错去协议化 & 无缝验码**：移除 `bm-session-transport.mjs`、`page-session-transport.mjs`、`two-step-verification.mjs`、`meta-session-transport.mjs` 中面向用户 `.message` 的 `（operation · stage · HTTP ...）` 工程后缀（保留 `.diagnostic` 与 `session-diagnostics.mjs` 白名单事件）；`bm-workbench.mjs` 与 `page-workbench.mjs` 在存在纯内存 `challengeId` 时直接平滑打开验证码核验，移除正常流程中的 `2136001` 与「前往原生页面」引导文案。
  - **授权权限极简收口**：`bm-management.mjs` / `bm-workbench.mjs` 移除 BM 增加主页 4 张嵌套权限大卡与 `PROFILE_PLUS_DELEGATE_PAGE` 英文枚举，保留平级「获取归属权」/「申请访问权限」两选一并自动按主页类型匹配完整可用/兼容任务集；`BM_INVITE_ROLE_LABELS` 改为纯中文「基本权限（普通成员）」与「完全控制（管理员）」；`page-management.mjs` 将松散 3 步卡片压缩为单屏紧凑表单 `#page-bulk-form`。
  - 同步更新受影响用例并新增 `tests/v21-seamless-2fa-and-permissions.test.mjs`，全量运行 `node scripts/check.mjs --unit-only` 通过（静态门禁 5/5 PASS，单元测试 512/512 PASS，fail 0，skip 0）。
