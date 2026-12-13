# 24 解锁 `inviteBmMember`（ADMIN）完整 10 项 `task_id` 真实契约

Status: ready-for-agent
Blocked by: 23

## 背景与上游依据

- 现网抓包实测：[invite-write-contract.md](../../bm-management/invite-write-contract.md)（§11–§12）· [invite-write-contract-run6-report.md](../../bm-management/invite-write-contract-run6-report.md)
- 前置任务：[23-unlock-bm-people-paging-invite-and-cancel.md](23-unlock-bm-people-paging-invite-and-cancel.md)

## 实施范围

### 1. 更新 `extension/config/session-contracts.json`

- 在 `writes.inviteBmMember.constants.roleTaskIds` 新增第 6 次运行零写入实测捕获的完整 10 项 `ADMIN` 常量数组：
  `["926381894526285", "603931664885191", "1327662214465567", "862159105082613", "6161001899617846786", "1633404653754086", "967306614466178", "2848818871965443", "245181923290198", "388517145453246"]`。
- 严禁改动 `extension/**/*.mjs` 中任何硬编码 `doc_id` 约束；`extension/contract-adapter.mjs` 已允许校验非空纯数字数组（含 19 位 `6161001899617846786`）。

### 2. 同步 `tests/bm-live-unlock-contracts.test.mjs` 与 `docs/HANDOFF-V2-ARCHITECTURE.md`

- 在 `tests/bm-live-unlock-contracts.test.mjs` 更新对实仓 `session-contracts.json` 的断言，校验 `roleTaskIds.ADMIN` 恰好包含上述 10 项、`inviteBmMember` 真实模式传入 `role: 'ADMIN'` 时发出完整 10 项 `business_account_task_ids` 并正确解析 `PENDING_INTEGRITY_REVIEW` 回执；保留「剥离 `ADMIN` 的自定义契约副本零网络请求 fail-closed 返回 `CONTRACT_UNCONFIGURED`」防御断言。
- 更新 `docs/HANDOFF-V2-ARCHITECTURE.md` §1.4 说明，注明 `inviteBmMember` 已同时解锁 `EMPLOYEE` 与 `ADMIN` 双角色。
- **兼容性红线**：严禁修改 `extension/meta-session-transport.mjs`、`extension/config/fixture.json` 与 `extension/net-rules.mjs`。

## 验收标准与门禁命令

- 本票仅变更外置常量配置、单测与文档说明，在仓库根目录运行轻量门禁即可（无需重跑 83s 全量 Chrome QA）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`（5 类静态门禁 `findings: 0`、全量单元测试 `fail 0`）。
- 交付时将变更清单与实测摘要追加至本票末尾的 Comments 章节。

## Comments

### 2026-12-02 实施交付与 `--unit-only` 门禁验收

- **变更文件清单**：
  1. `extension/config/session-contracts.json`：在 `writes.inviteBmMember.constants.roleTaskIds` 新增第 6 次运行零写入实测捕获的完整 10 项 `ADMIN` 数组（含第 5 项 19 位 `6161001899617846786`）。
  2. `tests/bm-live-unlock-contracts.test.mjs`：更新用例 1、4、5 对实仓 `session-contracts.json` 的断言，校验 `roleTaskIds.ADMIN` 完整 10 项、`inviteBmMember` 传入 `role: 'ADMIN'` 发出完整 10 项 `business_account_task_ids` 并正确解析 `PENDING_INTEGRITY_REVIEW` 回执、以及工作台 `reviewBmInvite` 对 `ADMIN` 预检放行；保留「剥离 `ADMIN` 的自定义契约副本零网络请求 fail-closed 返回 `CONTRACT_UNCONFIGURED`」防御断言。
  3. `tests/bm-transport-and-queue.test.mjs`：更新 `ADMIN` 断言为校验实仓 10 项 `roleTaskIds.ADMIN`，并补充剥离 `ADMIN` 的自定义契约副本零请求 fail-closed 返回 `CONTRACT_UNCONFIGURED` 断言。
  4. `docs/HANDOFF-V2-ARCHITECTURE.md`：更新 §1.4 说明，注明 `inviteBmMember` 已同时解锁 `EMPLOYEE` 与 `ADMIN`（完整 10 项 `business_account_task_ids`）双角色。
- **兼容性红线核对**：未修改 `extension/meta-session-transport.mjs`、`extension/config/fixture.json`、`extension/net-rules.mjs` 或任何 `extension/**/*.mjs`；零硬编码 `doc_id`。
- **轻量门禁实测**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`）：
  - 静态门禁扫描（5 类）：`PASS`（`doc_id 零硬编码`、`契约漂移`、`脱敏泄漏`、`Chrome QA 注册一致性`、`任务票 Comments 完整性` 全部 `findings: 0`）。
  - 全量单元测试（`node --test "tests/*.test.mjs"`）：`PASS`（`tests 426`、`pass 426`、`fail 0`）。
  - 汇总：`exit=0`，`失败项：0`。
