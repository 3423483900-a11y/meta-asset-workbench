# 19 Wave 4 全量 Chrome 隔离 QA 与统一门禁收口

Status: ready-for-agent
Blocked by: 18

## 背景与上游依据

- 规格依据：[V2 规格说明](../spec.md)（Testing Decisions 第三层：Chrome 隔离无外网端到端验收）
- 门禁与环境：[scripts/check.mjs](../../../scripts/check.mjs) · [local-env.md](../../../docs/agents/local-env.md) · [qa/README.md](../../../qa/README.md)
- 前置任务：[16-wave3-chrome-qa-and-gate-green.md](16-wave3-chrome-qa-and-gate-green.md) · [18-bm-add-page-workbench-and-ui.md](18-bm-add-page-workbench-and-ui.md)

## 实施范围

### 1. 扩展 `qa/workbench-actions.mjs`

- 补充 BM「增加资产 → 增加主页」辅助方法：打开抽屉（`openBmAddAssetDrawer`）、切换模式（「获取归属权」/「申请访问权限」）、展开/折叠风险提示、填写目标并触发双 ID 核对等。

### 2. 新增 `qa/chrome-bm-add-page.mjs`

- 在独立无外网 Chrome 隔离配置下端到端验证 Wave 4 BM 增加主页全部核心链路：
  1. 进入 `#nav-bm` 校验默认留白态禁用 `#bm-action-add-asset`；拉取 BM 后多选 2 个 BM 仍禁用，仅勾选单个 BM（`20001`）时启用；
  2. 打开「增加资产」抽屉，校验 V2 首期仅支持公共主页提示与 `<details id="bm-add-page-risk-notice">` 可折叠风险说明展开/收起；
  3. **分支①「获取归属权」**：输入 `https://www.facebook.com/profile.php?id=61500002001`、`61500002004`（已归属跳过）与 `61500002999`（双 ID 失败阻断），核验核对清单分列展示 `61500002001` 与内部 ID `32001`，确认提交仅入队 1 条并在 `#ops-drawer` 完成写后回查；
  4. **分支②「申请访问权限」**：核验默认「广告 + 成效分析」，同时提交 `61500002002`（自动获批）与 `61500002003`（待原主页方审批），核验 `#ops-drawer` 中两者回执文案明确区分；
  5. **2FA 熔断 + 关闭重开自动回挂 + 手动恢复**：提交 `61500002005` 触发 `SECURITY_CHALLENGE` 暂停并出现 Meta 原生 BM 设置页引导 → 关闭重开工作台校验 `#bm-blank-state` 保持留白（零自动列表请求）且 `#ops-ear-count` 自动回挂暂停批次 → 仪表盘核验身份 → 在 `#ops-drawer` 点击「恢复批次」直至完成；
  6. 仪表盘「复制脱敏诊断摘要」零敏感字段泄露，且全程 `HTTP(S) 请求 0`、`脚本错误 0`。

### 3. 接入统一门禁与更新验收文档

- 将 `'qa/chrome-bm-add-page.mjs'` 加入 `scripts/check.mjs` 的 `CHROME_QA_SCRIPTS` 列表（共 **9** 组 Chrome QA）；
- 同步更新 `tests/check-gate.test.mjs` 中 `CHROME_QA_SCRIPTS.length` 断言（`8 -> 9`）与包含校验；
- 更新 `qa/README.md`，补充 `qa/chrome-bm-add-page.mjs` 覆盖范围与 9 组全量门禁实测记录。

## 验收标准与门禁命令

- 在仓库根目录执行完整门禁（Chrome QA 阶段须以 `BypassSandbox: true` 运行）：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
- 必须全部通过退出码 `0`：
  1. 3 项静态门禁扫描全部 `PASS`（`findings: 0`）；
  2. 全量单元测试全部 `PASS`（`fail 0`、`skip 0`、`cancelled 0`）；
  3. 全部 9 组 Chrome 隔离 QA 脚本全部 `PASS`，且每组输出均包含 `HTTP(S) 请求 0` 与 `脚本错误 0`。
- 交付时将实测 Node/Chrome 版本、单测总数、9 组 QA 耗时与退出码追加至本票末尾的 Comments 章节。

## Comments

### 2026-12-02 Wave 4 全量 Chrome 隔离 QA 与统一门禁结项验收记录

- **变更文件**：
  - `qa/workbench-actions.mjs`：新增 BM「增加资产 → 增加主页」交互辅助方法（`openBmAddAssetDrawer`、`switchBmAddPageMode`、`toggleBmAddPageRiskNotice`、`reviewBmAddPages`）及按关键词定位批次卡状态辅助方法（`opsBatchCardStatus`）。
  - `qa/chrome-bm-add-page.mjs`：新增 Wave 4 BM 增加主页全链路无外网 Chrome 隔离 QA，完整验证：
    1. 留白态与多选 BM 禁用 `#bm-action-add-asset`、单选 `20001` 启用；
    2. 抽屉 V2 首期仅公共主页提示与 `<details id="bm-add-page-risk-notice">` 折叠展开及原生设置页引导链接；
    3. 分支①「获取归属权」：`https://www.facebook.com/profile.php?id=61500002001` + `61500002004`（已归属跳过）+ `61500002999`（双 ID 失败阻断），分列展示 `61500002001` / `32001`，确认仅入队 1 条并在 `#ops-drawer` 回查完成；
    4. 分支②「申请访问权限」：校验默认「广告 + 成效分析」，提交 `61500002002`（自动获批）与 `61500002003`（待原主页方审批），核验 `#ops-drawer` 回执文案明确区分；
    5. 2FA 熔断 + 重开自动回挂 + 手动恢复：提交 `61500002005` 触发 `SECURITY_CHALLENGE`（`2136001`）暂停并展示原生设置页引导 → 关闭重开工作台校验 `#bm-blank-state` 保持留白（零自动列表请求）且 `#ops-ear-count` 自动回挂暂停批次 → 仪表盘核验身份 → 在 `#ops-drawer` 点击「继续」手动恢复直至回查完成；
    6. 仪表盘「复制脱敏诊断摘要」零敏感字段泄露，全程 `HTTP(S) 请求 0`、`脚本错误 0`。
  - `scripts/check.mjs`、`tests/check-gate.test.mjs`、`qa/README.md`：将 `'qa/chrome-bm-add-page.mjs'` 纳入 `CHROME_QA_SCRIPTS`（共 9 组），同步更新单测数量断言（`8 -> 9`）与 `qa/README.md` Wave 4 验收记录。
- **实测环境与全量门禁结果**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`，退出码 `0`，总耗时 `78620 ms`）：
  - **Node 版本**：`v24.21.0`
  - **Chrome 版本**：`Chrome/158.0.8127.88`（未打包 MV3 扩展 `1.0.0`）
  - **静态门禁扫描**：`PASS`（`exit=0`，`142 ms`；`doc_id` 零硬编码 `89 ms` `findings: 0`、契约漂移 `1 ms` `findings: 0`、脱敏泄漏 `52 ms` `findings: 0`）
  - **全量单元测试**：`PASS`（`exit=0`，`1086 ms`；总计 `413` 项，`pass 413` / `fail 0` / `skip 0` / `cancelled 0`）
  - **9 组 Chrome 隔离 QA**：
    - `qa/chrome-smoke.mjs`：`PASS` | `exit=0` | `1690 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-queue.mjs`：`PASS` | `exit=0` | `1662 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-lookup.mjs`：`PASS` | `exit=0` | `1131 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-share.mjs`：`PASS` | `exit=0` | `5784 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-accept.mjs`：`PASS` | `exit=0` | `1342 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-assign.mjs`：`PASS` | `exit=0` | `19876 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-bm.mjs`：`PASS` | `exit=0` | `12674 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-page.mjs`：`PASS` | `exit=0` | `9532 ms` | `HTTP(S) 请求 0，脚本错误 0`
    - `qa/chrome-bm-add-page.mjs`：`PASS` | `exit=0` | `23697 ms` | `HTTP(S) 请求 0，脚本错误 0`
