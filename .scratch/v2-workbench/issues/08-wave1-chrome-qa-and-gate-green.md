# 08 Wave 1 全量 Chrome 隔离 QA 适配与统一门禁收口

Status: ready-for-agent
Blocked by: 06, 07

## 背景与上游依据

- 门禁脚本：[scripts/check.mjs](../../../scripts/check.mjs)（`CHROME_QA_SCRIPTS` 6 组脚本强制要求退出码 `0` 且标准输出包含 `HTTP(S) 请求 0` 与 `脚本错误 0`）
- 环境与验收手册：[docs/agents/local-env.md](../../../docs/agents/local-env.md)（Node 24 与 Chrome 路径、Chrome QA 需 `BypassSandbox: true`） · [qa/README.md](../../../qa/README.md)
- 现有脚本：`qa/workbench-actions.mjs`、`qa/chrome-{smoke,queue,lookup,share,accept,assign}.mjs`

## 实施范围

### 1. 更新共享 QA 控件辅助 `qa/workbench-actions.mjs`

- 适配 V2 4 入口左侧导航（`仪表盘` / `BM 管理` / `主页管理` / `像素管理`）、资产页默认留白与右上角「更新」筛选浮层、右侧悬浮「操作记录」抽屉及仪表盘身份/模式控件。

### 2. 适配并增强 6 组 Chrome 隔离 QA 脚本（保留全部 V1 核心断言不降级）

1. `qa/chrome-smoke.mjs`：
   - 验证扩展图标打开、切到空白页聚焦原标签、关闭后重开、4 条 DNR 规则；
   - 验证左侧严格 4 入口与左下角账号状态卡；
   - 验证仪表盘身份核验与错误场景（`missing` / `expired` / `unknown-bm`）禁用资产入口；
   - **新增**：在仪表盘点击「复制脱敏诊断摘要」，校验导出 JSON 含 `schemaVersion: 1`、`credentialsIncluded: false` 且无 Cookie/Token/邮箱/真实长 ID；
   - 验证真实模式本地 Graph 配置写入、核验与清除后停用，以及 3 个资产页初次进入均为默认留白。
2. `qa/chrome-queue.mjs`：
   - 确保隔离队列持久化、双宿主只读锁、关闭重开恢复、账号隔离、放弃未执行项与目标 BM 查无修正全绿。
3. `qa/chrome-lookup.mjs`：
   - 在 V2 `像素管理` 默认留白态点击「更新」按需拉取，并通过「分享查询」验证像素与广告账户按业务编号只读查询与分页完整度证据。
4. `qa/chrome-share.mjs`：
   - 在 V2 `像素管理` 按需拉取列表，验证 5 像素 4 态预检、跨 BM 自动拆批预览（若跨多 BM）、取消重开、确认后经右侧悬浮「操作记录」抽屉观测暂停/关闭重开/继续/刷新回查。
5. `qa/chrome-accept.mjs`：
   - 在 V2 `像素管理` 打开「待接受核验」抽屉，验证拦截含主页的混合协议 `50002`、按 `30002` 筛选核对协议 `50001`、接受、逐像素回查至「已完成」及关闭重开后进度保留。
6. `qa/chrome-assign.mjs`：
   - 在 V2 `像素管理` 历史共享无待接收协议场景下，验证按需拉取、已具备权限像素勾选、`40003` 禁用、`30003×40001` 已关联跳过、第二标签页限流熔断暂停、关闭重开后经右侧「操作记录」抽屉恢复完成，以及 `40004` 账户不可用跳过同账户余项。

### 3. 更新 `qa/README.md`

- 补充 Wave 1 V2 工作台 Chrome 隔离验收记录与控件演进说明。

## 验收标准与门禁命令

- 在仓库根目录执行完整门禁（Chrome QA 阶段须以 `BypassSandbox: true` 运行）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
- 必须全部通过退出码 `0`：
  1. 3 项静态门禁扫描全部 `PASS`（`findings: 0`）；
  2. 全量单元测试全部 `PASS`（`fail 0`、`skip 0`、`cancelled 0`）；
  3. 6 组 Chrome 隔离 QA 脚本全部 `PASS`，且每组输出均包含 `HTTP(S) 请求 0` 与 `脚本错误 0`。
- 交付时将实测 Node/Chrome 版本、单测总数、6 组 QA 耗时与退出码追加至本票 `## Comments` 作为 Wave 1 结项证据。

## Comments

### 2026-12-01 Wave 1 结项验收记录

- **变更文件**：
  - `extension/features/pixel-workbench.mjs`、`extension/features/pixel-management.mjs`、`extension/workbench.mjs`：启动核验与像素域初始化时自动检测并回挂 `mode + accountId + bmId` 持久化批次至 `opsQueue`（无持久化批次时零额外调用）；「待接受核验」切换核对不同协议前清理旧 `#pixel-accept-inspect-card`；剪贴板复制在无头环境下增加 `execCommand('copy')` 回退。
  - `extension/ui/ops-drawer.mjs`：为 `#ops-drawer` 内的「回查结果」按钮补充明确状态反馈（`正在回查结果…` / `本次回查已完成`）。
  - `tests/pixel-v2-workbench.test.mjs`：新增重开工作台自动回挂持久化批次至 `opsQueue` 且零 `listPixels` 请求的单元测试（全量共 358 项）。
  - `qa/chrome-driver.mjs`、`qa/workbench-actions.mjs`、`qa/chrome-{smoke,queue,lookup,share,accept,assign}.mjs`、`qa/README.md`：完成 V2 壳层、4 入口、账号状态卡、脱敏诊断摘要 JSON、3 资产页默认留白、按需「更新」及 `#ops-ear-tab` / `#ops-drawer` 全流程 Chrome 隔离 QA 适配与验收文档更新。
- **实测环境与门禁结果**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`，退出码 `0`，总耗时 `31140 ms`）：
  - **Node 版本**：`v24.21.0`
  - **Chrome 版本**：`Chrome/157.0.8103.80`（未打包 MV3 扩展 `1.0.0`）
  - **静态门禁扫描**：`PASS`（`exit=0`，`86 ms`；`doc_id` 零硬编码 `findings: 0`、契约漂移 `findings: 0`、脱敏泄漏 `findings: 0`）
  - **全量单元测试**：`PASS`（`exit=0`，`1028 ms`；总计 `358` 项，`pass 358` / `fail 0` / `skip 0` / `cancelled 0`）
  - **6 组 Chrome 隔离 QA**：
    - `qa/chrome-smoke.mjs`：`PASS` | `exit=0` | `2038 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-queue.mjs`：`PASS` | `exit=0` | `1661 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-lookup.mjs`：`PASS` | `exit=0` | `1248 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-share.mjs`：`PASS` | `exit=0` | `4971 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-accept.mjs`：`PASS` | `exit=0` | `1383 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-assign.mjs`：`PASS` | `exit=0` | `18722 ms` | `HTTP(S) 请求 0，脚本错误 0`
