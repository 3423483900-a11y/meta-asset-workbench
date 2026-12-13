# 12 Wave 2 全量 Chrome 隔离 QA 与统一门禁收口

Status: ready-for-agent
Blocked by: 10, 11

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（Testing Decisions 第三层：Chrome 隔离无外网端到端验收）
- 门禁与环境：[scripts/check.mjs](../../../scripts/check.mjs) · [local-env.md](../../../docs/agents/local-env.md) · [qa/README.md](../../../qa/README.md)
- 前置任务：[08-wave1-chrome-qa-and-gate-green.md](08-wave1-chrome-qa-and-gate-green.md) · [10-bm-workbench-list-connect-and-invite.md](10-bm-workbench-list-connect-and-invite.md) · [11-bm-remove-auth-admin-and-ad-accounts.md](11-bm-remove-auth-admin-and-ad-accounts.md)

## 实施范围

### 1. 扩展 `qa/workbench-actions.mjs`

- 补充 BM 管理页面操作辅助方法：进入「BM 管理」并验证默认留白、通过右上角「更新」浮层拉取 `所有 BM` / `按 BM ID 过滤`、表内搜索、打开与提交「接入 BM」「增加授权」「删除授权」抽屉及二次确认交互。

### 2. 新增 `qa/chrome-bm.mjs`

- 在独立无外网 Chrome 隔离配置下端到端验证 Wave 2 BM 管理全部核心链路：
  1. 初次进入「BM 管理」保持默认留白且零自动网络请求；
  2. 右上角「更新」按需拉取与表内搜索；
  3. 「接入 BM」非法链接拦截、按 `token` 去重、串行入队回查至「已处理」，且 `#ops-drawer` 条目标题不含明文 `token`；
  4. 「增加授权」默认 `EMPLOYEE`、切换 `ADMIN`、超过 15 项拦截、重复成员/待处理邀请跳过与待接受回执；
  5. 「删除授权」管理员页签「当前账号」禁选 + 二次确认后移出；广告账户页签 `owned` 禁选 + `client` 二次确认后移出；
  6. 关闭重开工作台自动回挂未完成 BM 批次至 `#ops-ear-tab` / `#ops-drawer`，且仪表盘「复制脱敏诊断摘要」零敏感字段泄露；
  7. 全程观测窗口 `HTTP(S) 请求 0`、`脚本错误 0`。

### 3. 接入统一门禁与更新验收文档

- 将 `'qa/chrome-bm.mjs'` 加入 `scripts/check.mjs` 的 `CHROME_QA_SCRIPTS` 列表（共 7 组 Chrome QA）；
- 同步更新 `tests/check-gate.test.mjs` 中 `CHROME_QA_SCRIPTS` 数量断言（由 `6` 更新为 `7`）；
- 更新 `qa/README.md`，补充 `qa/chrome-bm.mjs` 的覆盖范围与运行说明。

## 验收标准与门禁命令

- 在仓库根目录执行完整门禁（Chrome QA 阶段须以 `BypassSandbox: true` 运行）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
- 必须全部通过退出码 `0`：
  1. 3 项静态门禁扫描全部 `PASS`（`findings: 0`）；
  2. 全量单元测试全部 `PASS`（`fail 0`、`skip 0`、`cancelled 0`）；
  3. 全部 7 组 Chrome 隔离 QA 脚本全部 `PASS`，且每组输出均包含 `HTTP(S) 请求 0` 与 `脚本错误 0`。
- 交付时将实测 Node/Chrome 版本、单测总数、7 组 QA 耗时与退出码追加至本票 `## Comments`。

## Comments

### 2026-12-01 Wave 2 全量 Chrome 隔离 QA 与统一门禁结项验收记录

- **变更文件**：
  - `qa/workbench-actions.mjs`：新增 BM 管理页留白验证（`openBmBlank`）、更新浮层（`updateBm`）、搜索与勾选（`searchBm` / `selectBm`）、三大操作抽屉打开（`openBmConnectDrawer` / `openBmInviteDrawer` / `openBmRemoveAuthDrawer`）及操作记录抽屉关闭/按批次卡片标题状态断言（`closeOpsDrawer` / `opsBatchStatus`）。
  - `qa/chrome-bm.mjs`：新增 BM 管理全链路无外网 Chrome 隔离 QA，覆盖 `#nav-bm` 留白与零自动请求、「更新」所有 BM / 按 BM ID 过滤与表内搜索、「接入 BM」非法拦截/去重/脱敏标题/暂停重开自动回挂（零自动列表请求）与恢复完成、「增加授权」默认 `EMPLOYEE`/超 15 项拦截/切换 `ADMIN`/防重跳过与回查确认、「删除授权」单 BM 限制/删除管理员（当前账号禁选、搜索、二次确认移除回查消失）与删除广告账户（`owned` 禁选、`client` 二次确认移出回查消失）、仪表盘「复制脱敏诊断摘要」零敏感字段校验。
  - `scripts/check.mjs`、`tests/check-gate.test.mjs`、`qa/README.md`：将 `'qa/chrome-bm.mjs'` 纳入 `CHROME_QA_SCRIPTS`（共 7 组），同步更新单测数量断言（`6 -> 7`）与 `qa/README.md` Wave 2 验收记录。
- **实测环境与全量门禁结果**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`，退出码 `0`，总耗时 `47765 ms`）：
  - **Node 版本**：`v24.21.0`
  - **Chrome 版本**：`Chrome/157.0.8103.80`（未打包 MV3 扩展 `1.0.0`）
  - **静态门禁扫描**：`PASS`（`exit=0`，`140 ms`；`doc_id` 零硬编码 `findings: 0`、契约漂移 `findings: 0`、脱敏泄漏 `findings: 0`）
  - **全量单元测试**：`PASS`（`exit=0`，`1409 ms`；总计 `380` 项，`pass 380` / `fail 0` / `skip 0` / `cancelled 0`）
  - **7 组 Chrome 隔离 QA**：
    - `qa/chrome-smoke.mjs`：`PASS` | `exit=0` | `1977 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-queue.mjs`：`PASS` | `exit=0` | `1871 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-lookup.mjs`：`PASS` | `exit=0` | `1566 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-share.mjs`：`PASS` | `exit=0` | `5287 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-accept.mjs`：`PASS` | `exit=0` | `1611 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-assign.mjs`：`PASS` | `exit=0` | `18231 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-bm.mjs`：`PASS` | `exit=0` | `15669 ms` | `HTTP(S) 请求 0，脚本错误 0`
