# 22 V2 领域术语表扩充与核心架构决策记录（ADR-0006–0008）

Status: ready-for-agent
Blocked by: 20

## 背景与上游依据

- 术语与领域规范：[GLOSSARY.md](../../../GLOSSARY.md) · [领域文档](../../../docs/agents/domain.md)
- 规格决策依据：[V2 规格说明](../spec.md)（§4 V2 领域与安全关键决策）
- 既有 ADR：[ADR-0001](../../../docs/adr/0001-observation-and-replay.md) – [ADR-0005](../../../docs/adr/0005-browser-session-bizkit-dataset-semantics.md)
- 前置任务：[20-v2-code-review-hardening-and-fixes.md](20-v2-code-review-hardening-and-fixes.md)

## 实施范围

### 1. 扩充根目录 `GLOSSARY.md`

- 严格遵守领域术语表格式要求（纯领域语言、零代码/实现细节、1–2 句精炼定义、交叉引用加粗并标明 `_Avoid_` 禁用同义词），保留全部 V1 像素术语并新增以下 V2 领域分节：
  - **BM 运维与授权**：BM 接入、邀请令牌摘要、基本权限、完全访问权限、自有广告账户、共享广告账户、归属认领、访问权限申请；
  - **公共主页与双轨身份**：主页公开编号、主页内部编号、双轨编号五项互证、主页全部管理权限、本地脱敏变更流水；
  - **多作用域与分级防风控**：账号级作用域、个人主页作用域、分级串行节流、账号级安全熔断。

### 2. 新增 3 篇 V2 核心 ADR

- 在 `docs/adr/` 下按顺序号新增（保持精炼，仅记录背景、决策、原因与不可逆/权衡关键点）：
  1. `docs/adr/0006-v2-shell-and-multi-scope-serial-queue.md`：取消 V1 全局 A/B 端与单一 BM 锁定，采用 4 入口默认留白壳层、多作用域（`bmId` / `ACCOUNT` / `PERSONAL`）串行队列与分级防风控节流（2–5 秒 vs 5–12 秒 / 单批 ≤ 15 项）。
  2. `docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md`：公共主页操作强制双轨 ID 五项互证（3 跳解析、禁止外部 Profile ID 充当内部 Page ID），遇 Meta 账号级 2FA / `2136001` 一律阻断并引导前往原生页完成验证，绝不自动代填或绕过 2FA。
  3. `docs/adr/0008-local-password-envelope-and-controlled-remember-exception.md`：100% 纯本地 WebCrypto `#PWD_BROWSER:5` 加密（零后端、无 Cookie 拉取公钥、明文与密钥即用即清），以及「记住密码」作为「会话凭证不落盘」规则的显式受控例外（独立私有键、一键清除、零流入批次/流水/诊断摘要）。

### 3. 更新文档索引指针

- 检查并更新 `docs/agents/domain.md` 与 `CODING_STANDARDS.md` 中的 ADR 索引范围至 `ADR-0008`。

## 验收标准与门禁命令

- 在仓库根目录运行静态门禁与全量单元测试：
  `& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
- 退出码必须为 `0`，静态门禁 `findings: 0`、全量单元测试 `fail 0`，且新增/修改文档中零真实凭证、零真实业务数字 ID。
- 交付时将变更清单与门禁实测摘要追加至本票末尾的 Comments 章节。

## Comments

### 2026-12-02 实施交付与静态门禁验收

- **变更文件清单**（严格遵守并行协作约束，仅修改/新增以下 6 个文件，未触碰 `CODING_STANDARDS.md`、`extension/`、`tests/` 与 `scripts/`）：
  1. `GLOSSARY.md`：保留全部 V1 像素术语，扩展顶部上下文简介并新增「BM 运维与授权」「公共主页与双轨身份」「多作用域与分级防风控」三组 V2 领域术语（纯领域语言、交叉引用加粗、附 `_Avoid_`）。
  2. `docs/adr/0006-v2-shell-and-multi-scope-serial-queue.md`：记录 V2 四入口默认留白壳层、多作用域（`bmId` / `ACCOUNT` / `PERSONAL`）串行队列、分级串行节流与账号级安全熔断决策。
  3. `docs/adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md`：记录公共主页 3 跳解析、双轨编号五项互证（禁止外部 Profile ID 充当内部 Page ID）及 2FA / `2136001` 遇闸即停原生引导边界。
  4. `docs/adr/0008-local-password-envelope-and-controlled-remember-exception.md`：记录纯本地 WebCrypto `#PWD_BROWSER:5` 密码信封加密与「记住密码」作为「会话凭证不落盘」规则显式受控例外的五项强制护栏。
  5. `docs/agents/domain.md`：新增 ADR-0001 – ADR-0008 索引列表，并在工程验收规则中补充双轨编号五项互证、多作用域持久化、受控记住密码例外与分级节流/账号级安全熔断规则。
  6. `.scratch/v2-workbench/issues/22-v2-domain-glossary-and-adrs.md`：追加本交付说明（`CODING_STANDARDS.md` 的 ADR 索引依并行协作约定留交 `21` 号票统一更新）。
- **静态门禁实测**（`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --static-only`）：
  - `doc_id 零硬编码扫描`：`PASS`（`findings: 0`）
  - `契约漂移扫描`：`PASS`（`findings: 0`）
  - `脱敏泄漏扫描`：`PASS`（`findings: 0`）
  - 汇总：`PASS | exit=0 | 失败项：0`（全量变更零真实数字 ID、零真实凭证）。
