# 41 Wave 9 收尾复盘：1.0 封版文档同步、抓包手册升级与 2FA 脱敏静态门禁加固

Status: done
Blocked by: 40

## 背景与上游依据

- 复盘归档：[Wave 6–9D 收尾复盘（`#23`–`#40`）](../wave6-9d-retro.md)
- 前序任务：[Wave 9D 双轴审校硬缺陷加固、免重切直发与主页管理员列表视角自愈](40-wave9d-review-hardening-and-roster-ux.md)（`Status: done`）
- 目标文件：[docs/HANDOFF-V2-ARCHITECTURE.md](../../../docs/HANDOFF-V2-ARCHITECTURE.md) · [README.md](../../../README.md) · [docs/agents/live-capture-playbook.md](../../../docs/agents/live-capture-playbook.md) · [docs/agents/domain.md](../../../docs/agents/domain.md) · [CODING_STANDARDS.md](../../../CODING_STANDARDS.md) · [scripts/check.mjs](../../../scripts/check.mjs) · [tests/check-gate.test.mjs](../../../tests/check-gate.test.mjs)

> [!IMPORTANT]
> **1.0 封版硬红线**：本票为纯工程文档同步与静态门禁加固票，**严禁修改 `extension/` 与 `qa/` 下任何文件**（保持已通过全量门禁与真机终验的 1.0 扩展运行态代码 100% 冻结）。所有文档与测试样例必须保持 100% 脱敏。

---

## 实施范围（5 项文档同步与静态门禁加固）

### 1. 同步 `docs/HANDOFF-V2-ARCHITECTURE.md`

- **§1.2 两级故障停发与安全引导**：补充 Wave 9B–9D 插件内受控人工 6–8 位验证码抽屉闭环说明（支持 `EMAIL` 主渠道、`WHATSAPP`/`SMS` 多方式切换及前向兼容 `TOTP`，`PASSKEY`/CAPTCHA/Checkpoint 一律 fail-closed 降级 Meta 原生页，错 3 次硬熔断，验过自动原样重试被拦项并在批次 `finished` 终态自动切回个人主号）。
- **§1.4 契约现状**：将 `6 位安全验证码操作` 修正为 `6–8 位安全验证码操作`。
- **§2.1 壳层、会话与公共运行时**：`manifest.json` 权限说明补全 `cookies`（`storage`、`cookies`、`declarativeNetRequest`）。
- **§2.2 传输层索引**：`transports/two-step-verification.mjs` 将 `6 位数字校验` 修正为 `6–8 位数字校验`，并补充纯内存 `Vault` 生命周期与切号清理口径。
- **§2.3 通用 UI 与功能工作台**：在表格中补录 **`ui/verification-drawer.mjs`**（核心职责：6–8 位安全验证码输入抽屉、多渠道切换、错 3 次锁死、提交前立即清 DOM 输入与原生降级锚点）。
- **§4 单元测试索引**：在末尾核心单测列表中补齐 `wave9b-two-step-ui-and-resume` 与 `wave9d-review-hardening-and-roster-ux`。

### 2. 同步根目录 `README.md`

- 更新「右侧悬浮操作记录抽屉」「主页管理」「本地测试演练」说明，准确体现 1.0 已交付能力：
  - 主页「投放资格」真实数据源展示；
  - 插件内受控 6–8 位安全验证码抽屉与多渠道切换（`PASSKEY`/CAPTCHA 降级原生页、错 3 次锁死）；
  - 验过自动原样重试、终态自动切回个人主号，以及「管理员列表」视角自愈与关闭复原。
- 保持「统一门禁与 9 组 Chrome 隔离 QA」指令与当前 `scripts/check.mjs` 口径一致。

### 3. 升级 `docs/agents/live-capture-playbook.md`

- 新增**纯被动 CDP 脱敏监听（不驱动点击，用于验证插件自身端到端流量）**规范章节：明确窗口 A（`9222`）/ 窗口 B（`9223`）分工、严禁触碰真实广告账户红线。
- 补充 `RelayModern` `@defer` NDJSON 多段响应合并、`edge.*` 顶层字段核对，以及 `2136001` / 2FA 抓包脱敏纪律（严禁输出真实 6–8 位验证码、`encrypted_context` 原文或原始 `shared_prefs_data` 载荷，仅记录 `codeLength`、`valueShape`、`sharedPrefsDataType`、`avType`、`userType`、`avEqualsUser`）。
- 更新 **§6 即删 HAR 与零凭证复核清单**：将 `encrypted_context` 原文与原始 `shared_prefs_data` 纳入零凭证复核项。

### 4. 对齐 `docs/agents/domain.md` 与 `CODING_STANDARDS.md`

- **`docs/agents/domain.md`**：更新「按故障影响范围停发」段落，使 2FA / `2136001` 描述同步引用 [ADR-0007](../adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) 2026-12 Wave 9B–9C 修订口径（账号级安全熔断基线 + 受控人工 6–8 位数字验证码渠道例外与 `PASSKEY`/CAPTCHA fail-closed 降级）。
- **`CODING_STANDARDS.md`**：
  - **§1.3 单模块体积预警清单**：更新为当前实测超 1,500 行 / 50 KB 的 6 个模块（`bm-session-transport.mjs` 3,541 行 / 121.5 KB、`bm-workbench.mjs` 3,103 行 / 111.8 KB、`meta-session-transport.mjs` 2,683 行 / 98.4 KB [V1 冻结]、`page-workbench.mjs` 2,540 行 / 88.8 KB、`page-session-transport.mjs` 2,081 行 / 74.2 KB、`bm-management.mjs` 1,517 行 / 50.3 KB），并注明作为 1.0 封版后 `/improve-codebase-architecture` 专项拆分目标。
  - **§4.4 & §5**：补充 `ADR-0007` 2026-12 受控 6–8 位验证码纯内存 Vault 边界（`encrypted_context` 与验证码零落盘、错 3 次硬熔断）。
  - **新增「Wave 6–9D 防回归工程判断规范」小节**（精炼 5 条判断性规则）：
    1. 手写密码学或编码原语必须配置官方 RFC 向量与逐字节 MAC 断言；
    2. 多作用域停止位合并须先按各自作用域过滤豁免，再做合并；
    3. 按平台错误码分支的逻辑须用原始 GraphQL `errors` 响应测通解析与透传全链；
    4. 跨挂载工作台共享运行态按 `sessionSignal` 与 `batchId` 隔离，并对队列订阅做去重；
    5. 异步 `await` / `fetch` 返回后必须二次复核 `signal?.aborted`、`accountId`、`revision` 与 `beforeSend`。

### 5. 加固 `scripts/check.mjs` 2FA 高敏载荷脱敏扫描与 `tests/check-gate.test.mjs`

- 在 `scripts/check.mjs` 的 `scanSecretLeaks()` `rules` 数组中新增 2 条扫描规则（复用 `isAllowedPlaceholder` 排除 `@opaque_context@` / `@opaque_shared_prefs@` / `{...}` 等占位符，同时兼容转义引号 JSON 文本）：
  1. `secret-two-step-encrypted-context`：
     `/(?:\\?["'])?(?:encrypted_context|encryptedContext)(?:\\?["'])?\s*[:=]\s*\\?["']([A-Za-z0-9+/=_-]{40,})\\?["']/g`
  2. `secret-two-step-shared-prefs`：
     `/(?:\\?["'])?shared_prefs_data(?:\\?["'])?\s*[:=]\s*\\?["']([A-Za-z0-9+/=_-]{40,})\\?["']/g`
- 在 `tests/check-gate.test.mjs` 补充正反例单测：
  - 正例：真实长度（`>= 40` 字符）的 `encrypted_context` / `encryptedContext` / `shared_prefs_data` 载荷必须触发 `scanSecretLeaks` 告警；
  - 反例：`@opaque_context@`、`@opaque_shared_prefs@`、`{encrypted_context}` 与 `null` 必须干净放行。

---

## 验收标准与门禁命令

- 本票未修改 `extension/` 与 `qa/` 下任何文件，在仓库根目录运行静态门禁与全量单元测试即可：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`，5 类静态门禁全部 `PASS`（`findings: 0`），全量单元测试（`503+` 项）`fail 0`、`skip 0`、`cancelled 0`。
- 交付时将变更文件清单与 `--unit-only` 实测摘要追加至本票末尾的 `## Comments` 章节，并将本票 `Status:` 更新为 `done`。

## Comments

### 2026-12-04 实施完成与门禁实测摘要

#### 变更文件清单（`extension/` 与 `qa/` 保持 100% 冻结，未做任何修改）
- `docs/HANDOFF-V2-ARCHITECTURE.md`：同步 §1.2（受控插件内 6–8 位人工验证码闭环与终态回切个人主号）、§1.4（6–8 位安全验证码操作与 Wave 9B–9C 修订引用）、§2.1（`manifest.json` 补全 `cookies` 权限）、§2.2（`transports/two-step-verification.mjs` 6–8 位校验与纯内存 Vault 生命周期/请求后复核口径）、§2.3（补录 `ui/verification-drawer.mjs`）及 §4（补齐 `wave9b-two-step-ui-and-resume`、`wave9d-review-hardening-and-roster-ux` 单测索引）。
- `README.md`：同步右侧悬浮操作记录抽屉、BM/主页管理测试演练路径与 Chrome QA 描述，覆盖主页「投放资格」真实数据源、插件内 6–8 位验证码抽屉与多渠道切换、验过自动原样重试、终态自动切回个人主号及管理员列表视角自愈/复原。
- `docs/agents/live-capture-playbook.md`：新增 §5 纯被动 CDP 脱敏监听规范（窗口 A `9222` / 窗口 B `9223` 分工、严禁触碰广告账户）、`RelayModern` `@defer` NDJSON 多段合并与 `edge.*` 核对要点、`2136001`/2FA 脱敏字段采集规范，并在 §7 即删 HAR 复核清单中纳入 6–8 位验证码、`encrypted_context` 与 `shared_prefs_data`。
- `docs/agents/domain.md`：更新「按故障影响范围停发」段落，对齐 `ADR-0007` 2026-12 Wave 9B–9C 受控人工 6–8 位数字验证码渠道例外与 `PASSKEY`/CAPTCHA fail-closed 降级口径。
- `CODING_STANDARDS.md`：更新 §1.3 超 1,500 行 / 50 KB 大模块实测清单（6 个模块，列为 1.0 后 `/improve-codebase-architecture` 拆分目标）；补充 §4.4 & §5 的 `ADR-0007` 2026-12 纯内存 Vault 边界；新增 §6「Wave 6–9D 防回归工程判断规范」（5 条判断性规则）。
- `scripts/check.mjs`：在 `scanSecretLeaks()` 新增 `secret-two-step-encrypted-context` 与 `secret-two-step-shared-prefs` 两条 2FA 载荷防泄漏扫描规则（复用 `isAllowedPlaceholder` 放行占位符，兼容转义引号 JSON）。
- `tests/check-gate.test.mjs`：新增 2FA `encrypted_context` / `encryptedContext` / `shared_prefs_data` 正反例脱敏扫描单测（验证长度 `>= 40` 真实载荷告警脱敏，以及 `@opaque_context@`、`@opaque_shared_prefs@`、`{encrypted_context}`、`null` 与短测试占位符放行）。

#### 门禁实测摘要
- `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`：`exit=0`，总耗时 `2338 ms`，失败项 `0`：
  - 5 类静态门禁扫描全部 `PASS (findings: 0)`（`doc_id 零硬编码`、`契约漂移`、`脱敏泄漏`、`Chrome QA 注册一致性`、`任务票 Comments 完整性`）；
  - 全量单元测试 `504/504` 通过（`pass 504 / fail 0 / skip 0 / cancelled 0`）。
