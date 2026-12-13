# 21 V2 复盘收口：工程文档同步、抓包手册升级与静态门禁加固

Status: ready-for-agent
Blocked by: 20

## 背景与上游依据

- 复盘对象：[README.md](../../../README.md) · [V1 架构交接](../../../docs/HANDOFF-V1-ARCHITECTURE.md) · [现网抓包手册](../../../docs/agents/live-capture-playbook.md) · [编码规范](../../../CODING_STANDARDS.md) · [统一门禁脚本](../../../scripts/check.mjs) · [AGENTS.md](../../../AGENTS.md)
- 前置任务：[20-v2-code-review-hardening-and-fixes.md](20-v2-code-review-hardening-and-fixes.md)

## 实施范围

### 1. 同步入口文档与 V2 架构索引

- 更新根目录 `README.md` 为 V2 工作台完整说明：
  - 介绍纯黑白暗黑 4 入口（仪表盘、BM 管理、主页管理、像素管理）、默认留白与按需更新、右侧悬浮操作记录串行队列；
  - 补充 BM 管理、主页管理与像素管理三大本地测试演练路径；
  - 注明统一门禁入口 `node scripts/check.mjs`（支持 `--static-only` / `--unit-only`）与 9 组 Chrome 隔离 QA 概览。
- 新增 `docs/HANDOFF-V2-ARCHITECTURE.md`（保留 `docs/HANDOFF-V1-ARCHITECTURE.md` 历史完整）：
  - 汇总 V2 全部核心模块（`session-base.mjs`、`bm-session-transport.mjs`、`page-session-transport.mjs`、`password-envelope.mjs`、`ops-drawer.mjs`、`pixel/bm/page-*`）；
  - 完整记录 V2 存储键（含 `chrome.storage.session` 临时令牌键、`page.auth.remembered-password.v1.<accountId>` 受控例外键、`page.audit.v1.*` 本地流水键）；
  - 汇总 9 组 Chrome 隔离 QA 索引与入口指针，并在 `AGENTS.md` 补充 `docs/HANDOFF-V2-ARCHITECTURE.md` 导航链接。

### 2. 升级 `docs/agents/live-capture-playbook.md`

- 将 15 行 DSH 标准模板第 `05`–`06` 行更新为：**遇登录失效、密码重验、2FA 弹窗、`/checkpoint`、CAPTCHA 或 `2136001` 时保持前台页签、暂停自动化并主动通知操作员手动输入验证，待操作员确认完成再继续**（严禁自动代填、绕过或静默挂死）。
- 增补两条现网抓包经验纪律：
  - 禁用 `@example.com` 等被 Meta 拦截的域名，并递归提取完整 `variables` 子键与类型；
  - 新增「Chrome DevTools 手工导 HAR + 本地脱敏提取（替代 DSH 备用路径）」章节。

### 3. 沉淀 `/retro` 机械防回归门禁与判断性规范

- 扩展 `scripts/check.mjs`（含同步补充 `tests/check-gate.test.mjs` 单测）：
  - 新增静态校验确保 `CHROME_QA_SCRIPTS` 列表与 `qa/chrome-*.mjs` 文件集合双向一致，防止后续新增 Chrome QA 脚本漏接门禁；
  - 新增静态校验检查 `.scratch/v2-workbench/issues/*.md` 不存在重复 `## Comments` 章节损坏。
- 更新 `CODING_STANDARDS.md`：
  - 沉淀本轮 `/code-review` 的判断性规范：临时会话令牌走 `chrome.storage.session` 严禁落盘进批次、写后回查禁止以 `acknowledged && status === undefined` 放行、单模块体积预警与深模块按业务域拆分指引。

## 验收标准与门禁命令

- 在仓库根目录运行静态门禁与全量单元测试：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`，静态门禁（含新增检查项）全部 `PASS`（`findings: 0`），全量单元测试 `fail 0`、`skip 0`、`cancelled 0`。
- 交付时将变更文件清单与 `--unit-only` 实测摘要追加至本票末尾的 Comments 章节。

## Comments

### 2026-12-02 Wave 5 收口变更清单与门禁实测摘要

#### 1. 变更文件清单
- `docs/HANDOFF-V2-ARCHITECTURE.md`（新建）：汇总 V2 壳层、多作用域分级串行队列、两级熔断、双轨 ID 五项互证、纯本地密码信封与双通道契约现状；完整索引 `session-base.mjs`、`bm-session-transport.mjs`、`page-session-transport.mjs`、`password-envelope.mjs`、`ops-drawer.mjs`、`pixel/bm/page-*`、全部存储键（含 `bm.connect.session-tokens.v1.<accountId>`、`pixel.session-stop.v1.<mode>.<accountId>.__ACCOUNT_GLOBAL__.*`、`page.auth.remembered-password.v1.<accountId>`、`page.audit.v1.*`）与 9 组 Chrome 隔离 QA 入口（保留 `docs/HANDOFF-V1-ARCHITECTURE.md` 不变）。
- `AGENTS.md`：在「开发与验收导航」增补 `docs/HANDOFF-V2-ARCHITECTURE.md` 指针。
- `README.md`：升级为 V2 工作台完整说明（纯黑白暗黑 4 入口、默认留白按需更新、右侧悬浮操作记录串行队列、BM/主页/像素三大本地测试演练路径、统一门禁 `node scripts/check.mjs` 与 9 组 Chrome 隔离 QA 概览）。
- `docs/agents/live-capture-playbook.md`：更新 15 行 DSH 模板第 `05`–`06` 行（遇登录/密码/2FA/`/checkpoint`/CAPTCHA/`2136001` 保持前台页签暂停并通知人工接管）；补充禁用 `@example.com`、递归提取完整 `variables` 子键与类型，以及「Chrome DevTools 手工导 HAR + 本地脱敏提取」备用路径；顶部补充引用 `ADR-0007`–`ADR-0008`。
- `CODING_STANDARDS.md`：将顶部 ADR 索引更新为 `ADR-0002`–`ADR-0008`，沉淀单模块体积预警（`> 1,500 行 / 50 KB`）与深模块按业务子域拆分指引、写后回查禁以 `acknowledged && status === undefined` 放行、临时会话令牌仅走 `chrome.storage.session` 严禁落盘进批次，并同步更新提交前审查清单。
- `scripts/check.mjs`：新增 `CHROME_QA_HELPER_FILES`（排除 `qa/chrome-driver.mjs`）、`scanChromeQaDrift()`（双向校验 `CHROME_QA_SCRIPTS` 与 `qa/chrome-*.mjs` 一致性）与 `scanIssueCommentsIntegrity()`（校验 `.scratch/v2-workbench/issues/*.md` 无重复 `## Comments` 章节损坏），并接入 `runStaticChecks()` 与 `main()`（升级为 5 类静态门禁扫描）。
- `tests/check-gate.test.mjs`：升级干净夹具测试覆盖 5 类静态扫描，并新增 `scanChromeQaDrift` 与 `scanIssueCommentsIntegrity` 正反例单测。

#### 2. 门禁实测摘要（`scripts/check.mjs --unit-only`）
- **运行环境**：Node.js `v24.21.0`
- **门禁命令**：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- **总结果**：`exit=0`，失败项 `0`
  1. **静态门禁扫描（5 类）**：`PASS`（`doc_id` 零硬编码 `findings: 0`、契约漂移 `findings: 0`、脱敏泄漏 `findings: 0`、Chrome QA 注册一致性 `findings: 0`、任务票 Comments 完整性 `findings: 0`）
  2. **全量单元测试**：`PASS`（`421/421` 通过，`fail 0`、`cancelled 0`、`skipped 0`）
