# 16 Wave 3 全量 Chrome 隔离 QA 与统一门禁收口

Status: ready-for-agent
Blocked by: 14, 15

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（Testing Decisions 第三层：Chrome 隔离无外网端到端验收）
- 门禁与环境：[scripts/check.mjs](../../../scripts/check.mjs) · [local-env.md](../../../docs/agents/local-env.md) · [qa/README.md](../../../qa/README.md)
- 前置任务：[12-wave2-chrome-qa-and-gate-green.md](12-wave2-chrome-qa-and-gate-green.md) · [14-page-workbench-list-and-bulk-auth.md](14-page-workbench-list-and-bulk-auth.md) · [15-page-admin-roster-and-local-audit-log.md](15-page-admin-roster-and-local-audit-log.md)

## 实施范围

### 1. 扩展 `qa/workbench-actions.mjs`

- 补充主页管理页面辅助方法：进入 `#nav-page` 校验默认留白、通过右上角「更新」浮层拉取 `所有主页` / `按主页 ID 过滤` / `按 BM ID 过滤`、表内搜索、勾选主页及打开/切换「授权」抽屉的 3 个页签（`批量授权` / `管理员列表` / `权限变更记录`）。

### 2. 新增 `qa/chrome-page.mjs`

- 在独立无外网 Chrome 隔离配置下端到端验证 Wave 3 主页管理全部核心链路：
  1. 初次进入 `#nav-page` 保持默认留白且零自动网络请求；
  2. 右上角「更新」3 种范围拉取与表内实时搜索；
  3. 「授权 → 批量授权」三步引导：默认「全部管理权限」标注、超过 5 个受权人拦截、记住密码与一键「清除已记住密码」、入队回查至「已邀请，待接受」，并断言 `localStorage` 与 `chrome.storage.local` 批次记录中**零明文密码**；
  4. 触发 `2136001` 安全验证熔断暂停，关闭重开工作台自动回挂 `page_auth` 批次至 `#ops-ear-tab` / `#ops-drawer` 且主页管理保持默认留白（零自动列表请求）；
  5. 「授权 → 管理员列表」四段展示与二次确认撤销待处理授权；
  6. 「授权 → 权限变更记录」纯本地脱敏流水展示与零密码校验；
  7. 仪表盘「复制脱敏诊断摘要」零敏感字段泄露，且全程 `HTTP(S) 请求 0`、`脚本错误 0`。

### 3. 接入统一门禁与更新验收文档

- 将 `'qa/chrome-page.mjs'` 加入 `scripts/check.mjs` 的 `CHROME_QA_SCRIPTS` 列表（共 8 组 Chrome QA）；
- 同步更新 `tests/check-gate.test.mjs` 中 `CHROME_QA_SCRIPTS.length` 断言（`7 -> 8`）与包含校验；
- 更新 `qa/README.md`，补充 `qa/chrome-page.mjs` 覆盖范围与 8 组全量门禁实测记录。

## 验收标准与门禁命令

- 在仓库根目录执行完整门禁（Chrome QA 阶段须以 `BypassSandbox: true` 运行）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
- 必须全部通过退出码 `0`：
  1. 3 项静态门禁扫描全部 `PASS`（`findings: 0`）；
  2. 全量单元测试全部 `PASS`（`fail 0`、`skip 0`、`cancelled 0`）；
  3. 全部 8 组 Chrome 隔离 QA 脚本全部 `PASS`，且每组输出均包含 `HTTP(S) 请求 0` 与 `脚本错误 0`。
- 交付时将实测 Node/Chrome 版本、单测总数、8 组 QA 耗时与退出码追加至本票末尾的 Comments 章节。

## Comments

### 2026-12-01 Wave 3 全量 Chrome 隔离 QA 与统一门禁结项验收记录

- **变更文件**：
  - `qa/workbench-actions.mjs`：新增主页管理留白验证（`openPagesBlank`）、更新浮层（`updatePages` 支持 `all` / `pageIds` / `bmIds`）、表内搜索（`searchPages`）、勾选主页（`selectPage`）及打开/切换主页授权抽屉 3 页签（`openPageAuthDrawer` / `switchPageAuthTab`）。
  - `qa/chrome-page.mjs`：新增主页管理全链路无外网 Chrome 隔离 QA，覆盖 `#nav-page` 留白与零自动请求、「更新」3 种范围拉取与双轨 ID 分列展示及实时搜索、「授权 → 批量授权」默认全部管理权限/≤5 人拦截/记住与清除密码/入队回查与零明文密码持久化、`2136001` 安全验证熔断暂停及重开自动回挂（零自动列表请求）、「授权 → 管理员列表」`31001`/`31002` 切换与四段名册展示/无标识禁撤与二次确认撤销 `91001`、「授权 → 权限变更记录」纯本地脱敏流水与筛选清空、仪表盘「复制脱敏诊断摘要」零敏感字段校验。
  - `scripts/check.mjs`、`tests/check-gate.test.mjs`、`qa/README.md`：将 `'qa/chrome-page.mjs'` 纳入 `CHROME_QA_SCRIPTS`（共 8 组），同步更新单测数量断言（`7 -> 8`）与 `qa/README.md` Wave 3 验收记录。
- **实测环境与全量门禁结果**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`，退出码 `0`，总耗时 `47611 ms`）：
  - **Node 版本**：`v24.21.0`
  - **Chrome 版本**：`Chrome/158.0.8127.88`（未打包 MV3 扩展 `1.0.0`）
  - **静态门禁扫描**：`PASS`（`exit=0`，`106 ms`；`doc_id` 零硬编码 `62 ms` `findings: 0`、契约漂移 `1 ms` `findings: 0`、脱敏泄漏 `43 ms` `findings: 0`）
  - **全量单元测试**：`PASS`（`exit=0`，`1035 ms`；总计 `401` 项，`pass 401` / `fail 0` / `skip 0` / `cancelled 0`）
  - **8 组 Chrome 隔离 QA**：
    - `qa/chrome-smoke.mjs`：`PASS` | `exit=0` | `1456 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-queue.mjs`：`PASS` | `exit=0` | `1472 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-lookup.mjs`：`PASS` | `exit=0` | `942 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-share.mjs`：`PASS` | `exit=0` | `3229 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-accept.mjs`：`PASS` | `exit=0` | `1148 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-assign.mjs`：`PASS` | `exit=0` | `18775 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-bm.mjs`：`PASS` | `exit=0` | `10817 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-page.mjs`：`PASS` | `exit=0` | `8628 ms` | `HTTP(S) 请求 0，脚本错误 0`
