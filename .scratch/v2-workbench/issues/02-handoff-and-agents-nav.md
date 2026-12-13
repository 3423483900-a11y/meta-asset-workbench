# 02 补齐架构交接文档 Browser Session 索引与 AGENTS 导航指针

Status: ready-for-agent

## 背景与目标

V1 后期新增的 Browser Session 通道（`meta-session-transport.mjs`、`session-provider.mjs`、`net-rules.mjs`、`session-diagnostics.mjs`、`config/session-contracts.json`）尚未完整列入 `docs/HANDOFF-V1-ARCHITECTURE.md` 的「文件与入口索引」；同时仓库根目录 `AGENTS.md` 缺少指向 V1 交接索引、V2 编码规范、本机环境说明、抓包手册与门禁脚本的极简导航指针。本任务补齐这两处文档索引，确保后续开发与审查 Agent 可一键直达权威入口。

## 具体交付物

1. **更新 `docs/HANDOFF-V1-ARCHITECTURE.md`**：
   - 在「文件与入口索引 → 扩展」表格中补齐 Browser Session 相关文件及其入口与职责：
     - `meta-session-transport.mjs`
     - `session-provider.mjs`
     - `net-rules.mjs`
     - `session-diagnostics.mjs`
     - `config/session-contracts.json`
   - 在「文件与入口索引 → 测试、验收及原型资料」表格中核对并补全对应测试文件说明（含新增的 `session-diagnostics.test.mjs`、`check-gate.test.mjs` 及 Browser Session 覆盖说明，或标注引用 ADR-0004 与 ADR-0005）。
   - 保持文档原有 V1 正文事实与格式风格不变，不改动无关段落。
2. **更新 `AGENTS.md`**：
   - 保持极简风格，在末尾追加不超过 10 行的导航指针小节（如 `### 开发与验收导航`），直接链接到：
     - [V1 架构与文件索引](docs/HANDOFF-V1-ARCHITECTURE.md)
     - [编码与架构规范](CODING_STANDARDS.md)
     - [本机环境与沙盒说明](docs/agents/local-env.md)
     - [现网抓包与 HAR 纪律](docs/agents/live-capture-playbook.md)
     - 统一门禁命令 `node scripts/check.mjs`

## 工程边界与约束

- **建议在 01 与 03 完成后执行或最后合并**，以确保 `AGENTS.md` 指向的目标文件（`CODING_STANDARDS.md`、`docs/agents/local-env.md`、`docs/agents/live-capture-playbook.md`、`scripts/check.mjs`）均已真实存在；
- 严禁修改任何 `extension/`、`tests/` 或 `qa/` 代码；
- `AGENTS.md` 增量严格精简（不超过 10 行），避免上下文膨胀。

## 验收条件

1. `docs/HANDOFF-V1-ARCHITECTURE.md` 索引中完整列出上述 5 个 Browser Session 扩展文件及对应 ADR-0004 / ADR-0005 链接，且所有相对路径链接在仓库内均可解析到真实文件。
2. `AGENTS.md` 新增导航指针不超过 10 行，且所有指向的文档与脚本路径均真实存在。
3. 运行 `node scripts/check.mjs --static-only` 退出码为 `0`。

## Comments

### 2026-12-01 验收记录

- **前置文件核验**：确认 `scripts/check.mjs`、`CODING_STANDARDS.md`、`docs/agents/local-env.md`、`docs/agents/live-capture-playbook.md` 均已真实存在；`extension/meta-session-transport.mjs`、`extension/session-provider.mjs`、`extension/net-rules.mjs`、`extension/session-diagnostics.mjs`、`extension/config/session-contracts.json` 及 `docs/adr/0004-browser-session-transport.md`、`docs/adr/0005-browser-session-bizkit-dataset-semantics.md` 均已就绪。
- **文档更新**：
  - `docs/HANDOFF-V1-ARCHITECTURE.md`：「文件与入口索引 → 扩展」表格补齐上述 5 个 Browser Session 文件及其入口函数、职责与 ADR-0004 / ADR-0005 链接（+5 行）；「测试、验收及原型资料」测试表格补齐 `meta-session-transport`、`session-provider`、`net-rules`、`session-binding`、`session-diagnostics`、`check-gate`、`release-evidence` 覆盖说明及 ADR / `scripts/check.mjs` 链接（+2 行）。其余 V1 正文与回归记录保持不变。
  - `AGENTS.md`：末尾追加 `### 开发与验收导航` 小节（净增 6 行，符合 ≤10 行约束），链接至 `docs/HANDOFF-V1-ARCHITECTURE.md`、`CODING_STANDARDS.md`、`docs/agents/local-env.md`、`docs/agents/live-capture-playbook.md` 与 `scripts/check.mjs`。
- **代码零改动确认**：未修改任何 `extension/`、`tests/`、`qa/` 或 `scripts/` 代码文件。
- **链接与静态门禁验收**：
  - 相对路径链接校验（`AGENTS.md` 与 `docs/HANDOFF-V1-ARCHITECTURE.md`）：共核验 `35` 个相对路径链接，`missing: 0`。
  - 运行 `node scripts/check.mjs --static-only`（使用本机 Node.js 24 绝对路径）：退出码 `0`；`doc_id 零硬编码扫描`、`契约漂移扫描`、`脱敏泄漏扫描` 均 `PASS`（`findings: 0`）。
