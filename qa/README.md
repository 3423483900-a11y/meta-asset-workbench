# Chrome 工作台验收

2026-11-27 集成验收使用桌面 Chrome 157.0.8103.80 加载仓库根目录的 `extension/`。首版有 203 项单元测试，本次覆盖新增的真实模式配置、Graph 响应以及批次恢复。单元回归与六组 Chrome 验收的命令见[架构交接](../docs/HANDOFF-V1-ARCHITECTURE.md)。每票的证据与执行顺序见[任务清单](../.scratch/pixel-sharing/ticket-breakdown.md)。

在项目根目录运行下列命令。需要 Node.js 和本机 Chrome，测试使用 Node.js 标准库。

```powershell
node qa/chrome-smoke.mjs
```

默认加载根目录的 `extension/`。分票测试可以在命令末尾指定含有 `manifest.json` 的目录，例如 `node qa/chrome-smoke.mjs .worktrees/04/extension`。Windows 默认使用 Program Files 中的 Google Chrome，其他安装位置可通过环境变量 `CHROME_PATH` 指定可执行文件。

### 04 实测记录

Windows 上的 Chrome 157.0.8103.80 加载扩展 1.0.0 后，通过了以下检查。

| 操作 | 实测结果 |
| --- | --- |
| 加载未打包扩展，触发图标 | Chrome 启用扩展和 MV3 后台，工作台在独立标签页打开 |
| 切到空白页后再次触发图标 | 原标签重新获得焦点，工作台标签总数为一 |
| 关闭工作台后再触发图标 | 新的工作台标签正常打开 |
| 切换测试身份 | A 端显示账号 10001、BM 20001，B 端显示账号 10002、BM 20002 |
| 切换缺少授权、授权失效、当前 BM 无法核实 | 各自显示对应原因，业务入口停用。仅 BM 无法核实时仍显示已知 FB 账号 |
| 恢复授权有效，点击重新核验 | 显示 B 端已核实的账号和 BM |
| 切到真实模式，关闭并重开 | 本机缺少 Graph 授权时，账号与 BM 待核验，业务入口停用。重开后保留真实模式。临时配置中设置样本授权后，以受控响应核实账号和 BM；清除连接后，业务入口立即停用。 |

脚本每次创建临时独立配置，以 Chrome 自身的扩展安装和工具栏动作命令验证图标行为。动作由自动化触发。外部网络访问受本地代理及域名解析设置限制。测试在连接到该扩展后台及工作台页面后观察它们发起的 HTTP(S) 请求和脚本错误，本次两项计数均为 0。浏览器退出后移除本次临时配置。

### 扩展业务流程

06 的独立演练运行 `node qa/chrome-queue.mjs`。Chrome 157 在同一测试配置打开两个本地宿主，第二个宿主只读。关闭重开、切换账号、放弃未执行项以及「目标 BM 查无 → 修正 ID → 核对剩余项 → 确认」均在浏览器中通过。进度来自持久化队列；模拟提交与回查结果可在样本宿主中选择。

`chrome-driver.mjs` 导出 `withWorkbench(directory, test)` 和 `waitFor(description, read, timeout)`。前者启动浏览器并将 `open` 传给测试。调用 `await open()` 会激活空白页、触发图标并返回工作台，可通过 `page.evaluate(expression)` 读取界面或操作已显示的控件。用 `page.refocus()` 检查切换标签后能否返回，用 `page.close()` 和 `open()` 检查批次恢复。重新打开前后的 `page.id` 可用于区分标签。

07 使用测试身份 A，08 和 09 使用测试身份 B。先在概览切换身份，等页面显示对应账号与 BM，再从侧栏进入业务入口。业务脚本应通过工作台勾选、筛选、确认或取消，读取呈现给操作员的进度。等待串行批次时，可为 `waitFor` 传入容纳多次 2–5 秒间隔的超时。

### 07 分享、暂停与继续

运行 `node qa/chrome-share.mjs`。使用 A 端测试身份，勾选 30001、30003、30005、30006、30007 后向 20002 打开分享抽屉。预查依次显示已在待接受协议、权限齐全、权限明细不足，以及两个可提交项。Chrome 实测取消后可重新核对。确认后等 30006 取得协议证据，关闭工作台，重开时 30007 仍为未提交。手动继续后两项均可查到目标协议，工作台与后台外部请求及脚本错误为零。

### 08 接受协议和验证权限

运行 `node qa/chrome-accept.mjs`。Chrome 157 实测协议 50002 因含主页而停用接受按钮。按 30002 筛选仍可核对协议 50001 的两颗像素。接受后首项权限齐全，另一项显示「已接受，待验证」；手动回查后两项均显示「已完成」。重开工作台可从进度明细找到同一协议。测试期间工作台和扩展后台的外部请求、脚本错误均为零。

### 09 独立分配和账户停用

运行 `node qa/chrome-assign.mjs`。脚本开两个临时 Chrome 配置，分别验证正常分配和账户级错误。两次均先在「B 端历史共享 · 无待接收协议」场景确认协议列表为空，再从「分配给广告账户」独立进入。

| 场景 | Chrome 157 实测结果 |
| --- | --- |
| 30003、30004 分配给 40001、40002 | 四项组合，30003 × 40001 已关联并跳过。确认后关闭并重开，手动继续后其余三项均回查到关联。 |
| 30003、30004 分配给 40004、40002 | 40004 首项明确返回账户不可用，余下同账户项跳过。40002 的两项均回查完成。 |

两次运行中观察到的工作台及扩展后台外部请求和脚本错误均为零。

正常分配场景还会在同一 Chrome 配置打开第二个工作台标签页，由受控的协议读取返回限流。平台等待期为 400 毫秒。第一张标签页立即显示「已暂停」，5.1 秒后仍有未提交项。关闭再重开，点击「继续」后才会发出剩余项。

## Wave 1（V2 工作台）Chrome 隔离验收记录

2026-12-01 完成 Wave 1 V2 工作台壳层与统一像素管理全量 Chrome 隔离验收及统一门禁收口（Node `v24.21.0`、桌面 `Chrome/157.0.8103.80`、未打包扩展 `1.0.0`）。

### V2 控件与交互演进

- **左侧导航与账号状态卡**：左侧固定 4 入口（`#nav-dashboard` 仪表盘、`#nav-bm` BM 管理、`#nav-page` 主页管理、`#nav-pixel` 像素管理），左下角提供账号状态卡 `#sidebar-identity-card`（点击返回仪表盘）。
- **仪表盘环境与诊断**：数据来源改为分段按钮 `#mode-live` / `#mode-fixture`；新增「复制脱敏诊断摘要」`#copy-diagnostics`，输出经白名单脱敏的 JSON（`schemaVersion: 1`、`credentialsIncluded: false`、零凭证与零明文身份）。
- **默认留白与按需拉取**：`BM 管理`、`主页管理`、`像素管理` 初次进入均保持默认留白与零自动请求；「像素管理」通过右上角「更新」（`#pixel-update-trigger`）浮层按需选择范围（所有像素 / 按像素 ID / 按 BM ID）拉取。
- **右侧悬浮操作记录抽屉**：`#ops-ear-tab` / `#ops-drawer` 统一聚合当前 `mode + accountId` 下各 `bmId` 的串行批次，支持暂停、关闭重开自动回挂恢复、继续、回查结果与放弃未执行项。
- **QA 辅助演进**：`qa/chrome-driver.mjs` 兼容 V2 页面标题 `Meta 资产工作台`；`qa/workbench-actions.mjs` 新增 `openPixelsBlank()`、`updatePixels()`、`openOpsDrawer()`、`opsRow()` 与 V2 身份切换辅助。

### 全量门禁实测汇总

执行 `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`（总耗时 `31140 ms`，退出码 `0`）：

| 阶段 / 脚本 | 结果 | 退出码 | 耗时 | 关键实测断言 |
| --- | --- | --- | --- | --- |
| 静态门禁扫描（3 项） | PASS | `0` | `86 ms` | `doc_id` 零硬编码、契约漂移、脱敏泄漏均 `findings: 0` |
| 全量单元测试 | PASS | `0` | `1028 ms` | `358` 项全部通过（`fail 0` / `skip 0` / `cancelled 0`） |
| `qa/chrome-smoke.mjs` | PASS | `0` | `2038 ms` | 4 DNR 规则、严格 4 入口、账号卡、脱敏摘要 JSON、3 资产页留白、真实模式离线核验，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-queue.mjs` | PASS | `0` | `1661 ms` | 队列持久化、双宿主只读锁、重开恢复、账号隔离、放弃与目标修正，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-lookup.mjs` | PASS | `0` | `1248 ms` | 像素管理留白按需拉取、「分享查询」只读核验、像素与广告账户业务编号查找及分页完整度证据，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-share.mjs` | PASS | `0` | `4971 ms` | 5 像素 4 态预检、取消重开、经 `#ops-drawer` 暂停/重开恢复/继续/逐项回查，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-accept.mjs` | PASS | `0` | `1383 ms` | 「待接受核验」拦截混合协议 `50002`、按 `30002` 筛选核对 `50001`、接受与逐像素完成及重开保留，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-assign.mjs` | PASS | `0` | `18722 ms` | 按需拉取、`40003` 禁用、`30003×40001` 跳过、限流熔断暂停、重开经 `#ops-drawer` 恢复完成、`40004` 跳过余项，`HTTP(S) 请求 0`，`脚本错误 0` |

## Wave 2（BM 管理）Chrome 隔离验收记录

2026-12-01 完成 Wave 2「BM 管理」全量 Chrome 隔离验收与统一门禁收口（Node `v24.21.0`、桌面 `Chrome/157.0.8103.80`、未打包扩展 `1.0.0`）。

### `qa/chrome-bm.mjs` 覆盖范围与运行方式

单独运行：

```powershell
node qa/chrome-bm.mjs
```

验证内容（`qa/workbench-actions.mjs` 新增 BM 管理与 `#ops-drawer` 辅助方法）：

1. **默认留白与零自动请求**：切至测试账号 A 并进入 `#nav-bm`，确认 `#bm-blank-state` 存在、无表格渲染、可发起「接入 BM」，未勾选 BM 时禁用「增加授权」与「删除授权」。
2. **「更新」浮层与表内搜索**：通过 `#bm-update-trigger` / `#bm-update-confirm` 验证「所有 BM」（3 个关联 BM）与「按 BM ID 过滤」（`20001, 20003`）及 `#bm-table-search` 搜索过滤。
3. **「接入 BM」与重开自动回挂**：验证非法链接拦截、按 `token` 去重、透传参数保留、核对抽屉及 `#ops-drawer` 标题不含完整明文 `token`；首项完成后暂停并关闭重开工作台，确认 BM 管理页仍保持留白零自动列表请求且未完成批次自动回挂至 `#ops-ear-tab` / `#ops-drawer`，继续执行后回查加入 `20010`、`20011`。
4. **「增加授权」**：单选已核验主 BM `20001`，验证默认 `EMPLOYEE`、超 `15` 个邮箱拦截、切换 `ADMIN`、既有同权限成员与待处理邀请防重跳过，以及新邮箱回查确认「已邀请，待接受」。
5. **「删除授权」**：核验多选 BM 禁用、单选 `20001` 启用；「删除管理员」页签验证当前账号（测试账号 A）禁用勾选、搜索过滤、勾选可移除成员与待处理邀请并经二次确认移除且回查消失；「删除广告账户」页签验证自有资产（`owned`，`41001`）禁用勾选、共享访问权限（`client`，`41002`）经二次确认移出且回查消失。
6. **仪表盘脱敏诊断摘要**：全部 BM 批次完成后切回仪表盘点击「复制脱敏诊断摘要」，验证导出 JSON 零敏感字段（不含 `token`、邮箱、真实 ID 与名称）。

### Wave 2 全量门禁实测汇总（7 组 Chrome 隔离 QA）

执行 `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`（总耗时 `47765 ms`，退出码 `0`）：

| 阶段 / 脚本 | 结果 | 退出码 | 耗时 | 关键实测断言 |
| --- | --- | --- | --- | --- |
| 静态门禁扫描（3 项） | PASS | `0` | `140 ms` | `doc_id` 零硬编码、契约漂移、脱敏泄漏均 `findings: 0` |
| 全量单元测试 | PASS | `0` | `1409 ms` | `380` 项全部通过（`fail 0` / `skip 0` / `cancelled 0`） |
| `qa/chrome-smoke.mjs` | PASS | `0` | `1977 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-queue.mjs` | PASS | `0` | `1871 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-lookup.mjs` | PASS | `0` | `1566 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-share.mjs` | PASS | `0` | `5287 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-accept.mjs` | PASS | `0` | `1611 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-assign.mjs` | PASS | `0` | `18231 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-bm.mjs` | PASS | `0` | `15669 ms` | BM 管理全链路端到端验收通过，`HTTP(S) 请求 0`，`脚本错误 0` |

## Wave 3（主页管理）Chrome 隔离验收记录

2026-12-01 完成 Wave 3「主页管理」全量 Chrome 隔离验收与统一门禁收口（Node `v24.21.0`、桌面 `Chrome/158.0.8127.88`、未打包扩展 `1.0.0`）。

### `qa/chrome-page.mjs` 覆盖范围与运行方式

单独运行：

```powershell
node qa/chrome-page.mjs
```

验证内容（`qa/workbench-actions.mjs` 新增主页管理辅助方法 `openPagesBlank`、`updatePages`、`searchPages`、`selectPage`、`switchPageAuthTab`、`openPageAuthDrawer`）：

1. **默认留白与零自动请求**：切至测试账号 A 并进入 `#nav-page`，确认 `#page-blank-state` 存在、无表格渲染、未勾选主页时禁用「授权」、允许直接查看「权限记录」。
2. **「更新」浮层与表内搜索**：通过 `#page-update-trigger` / `#page-update-confirm` 验证 3 种范围（`所有主页` `31001`–`31004`、`按主页 ID 过滤`、`按 BM ID 过滤` `20001`）、表头双轨 ID（`内部 ID` 与 `Profile ID`）分列展示及 `#page-table-search` 实时搜索。
3. **「授权 → 批量授权」与零明文落盘**：勾选 `31001` 打开抽屉，核验默认「全部管理权限」标注、`> 5` 个受权人拦截；提交 `alice.ops` 并勾选「记住密码（`#page-bulk-remember`）」入队并在 `#ops-drawer`（个人主页作用域）回查「已邀请，待接受」；重开抽屉验证「清除已记住密码（`#page-bulk-clear-remembered`）」一键抹除，且 `localStorage` 与 `chrome.storage.local` 批次记录及审计流水中均零明文密码。
4. **2136001 安全验证熔断与重开回挂**：触发 `2136001`（`challenge.user`）使 `page_auth` 批次暂停，关闭重开工作台确认 `#nav-page` 仍保持默认留白（零自动列表请求），且暂停批次自动回挂至 `#ops-ear-tab` / `#ops-drawer`。
5. **「授权 → 管理员列表（`#page-auth-tab-roster`）」**：切换查看 `31001` 与 `31002`，核验双轨 ID（`#page-roster-internal-id` / `#page-roster-profile-id`）与四段名册（个人管理员、待处理授权、合作 BM、归属 BM）；验证无取消标识项（`88012`）禁用、可撤销项（`inviteId` `91001`）经二次确认（`#page-roster-cancel-confirm` / `#page-roster-cancel-confirm-btn`）撤销并从列表消失。
6. **「授权 → 权限变更记录（`#page-auth-tab-audit`）」**：验证纯本地脱敏操作流水包含批量授权与撤销待处理授权、支持搜索/类型/状态筛选、零明文密码，以及二次确认清空。
7. **仪表盘脱敏诊断摘要**：返回仪表盘点击「复制脱敏诊断摘要」，验证 `schemaVersion: 1`、`credentialsIncluded: false` 且零明文密码/凭证/真实 ID。

### Wave 3 全量门禁实测汇总（8 组 Chrome 隔离 QA）

执行 `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`（总耗时 `47611 ms`，退出码 `0`）：

| 阶段 / 脚本 | 结果 | 退出码 | 耗时 | 关键实测断言 |
| --- | --- | --- | --- | --- |
| 静态门禁扫描（3 项） | PASS | `0` | `106 ms` | `doc_id` 零硬编码、契约漂移、脱敏泄漏均 `findings: 0` |
| 全量单元测试 | PASS | `0` | `1035 ms` | `401` 项全部通过（`fail 0` / `skip 0` / `cancelled 0`） |
| `qa/chrome-smoke.mjs` | PASS | `0` | `1456 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-queue.mjs` | PASS | `0` | `1472 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-lookup.mjs` | PASS | `0` | `942 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-share.mjs` | PASS | `0` | `3229 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-accept.mjs` | PASS | `0` | `1148 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-assign.mjs` | PASS | `0` | `18775 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-bm.mjs` | PASS | `0` | `10817 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-page.mjs` | PASS | `0` | `8628 ms` | 主页管理全链路端到端验收通过，`HTTP(S) 请求 0`，`脚本错误 0` |

## Wave 4（BM 增加主页）Chrome 隔离验收记录

2026-12-02 完成 Wave 4「BM 增加资产 → 增加主页」全量 Chrome 隔离验收与统一门禁收口。

### `qa/chrome-bm-add-page.mjs` 覆盖范围与运行方式

单独运行：

```powershell
node qa/chrome-bm-add-page.mjs
```

验证内容（`qa/workbench-actions.mjs` 新增 `openBmAddAssetDrawer`、`switchBmAddPageMode`、`toggleBmAddPageRiskNotice`、`reviewBmAddPages`、`opsBatchCardStatus`）：

1. **留白态与 BM 勾选门禁**：校验 `#nav-bm` 留白态禁用 `#bm-action-add-asset`，拉取 BM 后多选 2 个 BM 仍禁用，仅单选 `20001` 时启用。
2. **抽屉首期范围与风险提示**：校验 V2 首期仅支持公共主页提示与 `<details id="bm-add-page-risk-notice">` 折叠展开及原生设置页引导链接。
3. **分支①「获取归属权」**：输入 `https://www.facebook.com/profile.php?id=61500002001`、`61500002004`（已归属跳过）与 `61500002999`（双 ID 失败阻断），核验分列双 ID（`61500002001` / `32001`），确认仅入队 1 条并在 `#ops-drawer` 完成写后回查。
4. **分支②「申请访问权限」**：核验默认「广告 + 成效分析」，同时提交 `61500002002`（自动获批）与 `61500002003`（待原主页方审批），核验 `#ops-drawer` 回执文案明确区分。
5. **2FA 熔断 + 重开自动回挂 + 手动恢复**：提交 `61500002005` 触发 `SECURITY_CHALLENGE`（`2136001`）暂停并展示原生设置页引导 → 关闭重开工作台校验 `#bm-blank-state` 保持留白（零自动列表请求）且 `#ops-ear-count` 自动回挂暂停批次 → 仪表盘重新核验身份 → 在 `#ops-drawer` 点击「继续」手动恢复直至回查结束。
6. **仪表盘脱敏诊断摘要**：验证「复制脱敏诊断摘要」零敏感字段泄露，全程 `HTTP(S) 请求 0`、`脚本错误 0`。

### Wave 4 全量门禁实测汇总（9 组 Chrome 隔离 QA）

2026-12-02 执行 `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`（Node `v24.21.0`、桌面 `Chrome/158.0.8127.88`、未打包扩展 `1.0.0`，总耗时 `78620 ms`，退出码 `0`）：

| 阶段 / 脚本 | 结果 | 退出码 | 耗时 | 关键实测断言 |
| --- | --- | --- | --- | --- |
| 静态门禁扫描（3 项） | PASS | `0` | `142 ms` | `doc_id` 零硬编码（`89 ms`）、契约漂移（`1 ms`）、脱敏泄漏（`52 ms`）均 `findings: 0` |
| 全量单元测试 | PASS | `0` | `1086 ms` | `413` 项全部通过（`fail 0` / `skip 0` / `cancelled 0`） |
| `qa/chrome-smoke.mjs` | PASS | `0` | `1690 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-queue.mjs` | PASS | `0` | `1662 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-lookup.mjs` | PASS | `0` | `1131 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-share.mjs` | PASS | `0` | `5784 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-accept.mjs` | PASS | `0` | `1342 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-assign.mjs` | PASS | `0` | `19876 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-bm.mjs` | PASS | `0` | `12674 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-page.mjs` | PASS | `0` | `9532 ms` | `HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-bm-add-page.mjs` | PASS | `0` | `23697 ms` | BM 增加主页全链路端到端验收通过，`HTTP(S) 请求 0`，`脚本错误 0` |

## V2.1（全闭环重塑）Chrome 隔离验收记录

2026-12-08 完成 V2.1 全闭环重塑全量 Chrome 隔离验收与统一门禁收口（Node `v24.21.0`、桌面 `Chrome/158.0.8127.107`、未打包扩展 `1.0.0`）。

### V2.1 QA 演进摘要

- **`qa/workbench-actions.mjs`**：`identity()` 适配非 UI `globalThis.__WB_QA__.setEnvironment()` 离线夹具控制接缝；新增 `inlineRow()` 校验抽屉内就地执行视图；新增 `readDiagnosticsJson()` 拦截剪贴板读取侧栏「复制排障日志」JSON；更新 `switchBmAddPageMode()` 与 `switchPageAuthTab()` 适配平级两选一及废除窄抽屉审计表。
- **9 组 `qa/chrome-*.mjs` 全量对齐**：全面校验去工程化纯黑白灰壳层、BM 4 列 / 主页 4 列 / 像素 5 列极简表与 `20 / 30 / 50`（默认 `20`）底部分页栏、抽屉内就地执行视图与单条 `↻ 刷新`、BM 增加广告账户、主页移除合作 BM（`20003`）、以及像素纯像素协议「一键接收」入口。

### V2.1 全量门禁实测汇总（9 组 Chrome 隔离 QA）

执行 `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`（总耗时 `102826 ms`，退出码 `0`）：

| 阶段 / 脚本 | 结果 | 退出码 | 耗时 | 关键实测断言 |
| --- | --- | --- | --- | --- |
| 静态门禁扫描（5 项） | PASS | `0` | `427 ms` | `doc_id` 零硬编码（`335 ms`）、契约漂移（`1 ms`）、脱敏泄漏（`78 ms`）、Chrome QA 注册一致性（`1 ms`）、任务票 Comments 完整性（`12 ms`）均 `findings: 0` |
| 全量单元测试 | PASS | `0` | `1865 ms` | `527` 项全部通过（`fail 0` / `skip 0` / `cancelled 0`） |
| `qa/chrome-smoke.mjs` | PASS | `0` | `1643 ms` | 去工程化壳层、4 DNR 规则、`__WB_QA__` 切换、排障日志脱敏、3 页留白与真实模式核验，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-queue.mjs` | PASS | `0` | `1647 ms` | 离线队列持久化、双宿主只读锁、重开恢复、账号隔离、放弃与目标修正，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-lookup.mjs` | PASS | `0` | `1149 ms` | 像素管理留白按需拉取、「分享查询」只读核验、像素与广告账户查找及分页证据，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-share.mjs` | PASS | `0` | `3669 ms` | 4 态预检、抽屉内就地执行暂停、重开经 `#ops-drawer` 恢复、回查及单条 `↻ 刷新`，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-accept.mjs` | PASS | `0` | `1284 ms` | 混合协议拦截、`一键接收` 入口校验、按像素筛选、整份接受与逐像素完成及重开保留，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-assign.mjs` | PASS | `0` | `18457 ms` | 抽屉内就地执行、已关联跳过、限流暂停重开经 `#ops-drawer` 恢复及 `40004` 熔断，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-bm.mjs` | PASS | `0` | `11997 ms` | BM 4 列极简表、`20/30/50` 分页栏、接入 BM、增加授权（纯中文角色）、删除管理员/广告账户，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-page.mjs` | PASS | `0` | `29426 ms` | 主页 4 列极简表、`20/30/50` 分页栏、紧凑单屏批量授权、名册撤销 `91001` 与移除合作 BM `20003`、2FA 验码重试，`HTTP(S) 请求 0`，`脚本错误 0` |
| `qa/chrome-bm-add-page.mjs` | PASS | `0` | `31260 ms` | 平级两选一、双 ID 核对、2FA 熔断与验码重试、V2.1 BM 增加广告账户（`act_41099`）全闭环，`HTTP(S) 请求 0`，`脚本错误 0` |
