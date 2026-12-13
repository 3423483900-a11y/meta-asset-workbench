## Agent skills

### Issue tracker

在 `.scratch/` 中创建或查找需求、任务时，遵循[本地任务追踪约定](docs/agents/issue-tracker.md)。

### Triage labels

给任务分诊或更新分诊标签时，使用[分诊标签表](docs/agents/triage-labels.md)。

### Domain docs

本项目共用根目录的 `GLOSSARY.md` 和 `docs/adr/` 下的架构决策记录（ADR）。分析代码或提出设计变更前，先阅读术语表和与任务相关的 ADR。编写规格、任务或测试时沿用已定义的术语。提案与已有决策冲突时，引用对应的 ADR 并说明原因。具体规则见[领域文档约定](docs/agents/domain.md)。

修改或审查资产编号、列表分页、传输通道、身份存储或批次熔断时，按[领域文档中的工程验收规则](docs/agents/domain.md#工程验收规则)逐项核对。规划公共主页授权或 BM 成员邀请时，从 [V1 复盘与 V2 接入清单](docs/V1-RETRO.md)进入。

### 开发与验收导航

- [V2 架构与文件索引](docs/HANDOFF-V2-ARCHITECTURE.md) · [Meta 协议与 Graph 迁移参考](docs/META-PROTOCOL-REFERENCE.md) · [V1 架构与文件索引](docs/HANDOFF-V1-ARCHITECTURE.md) · [编码与架构规范](CODING_STANDARDS.md)
- [本机环境与沙盒说明](docs/agents/local-env.md) · [现网抓包与 HAR 纪律](docs/agents/live-capture-playbook.md)
- 统一门禁：[scripts/check.mjs](scripts/check.mjs)（`node scripts/check.mjs`，支持 `--static-only` / `--unit-only`）
