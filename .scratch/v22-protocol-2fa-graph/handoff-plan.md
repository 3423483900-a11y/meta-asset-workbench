# V2.2 协议加固、全链路插件内 2FA 闭环与 Graph 迁移执行规划

> **主引用文档**：[docs/META-PROTOCOL-REFERENCE.md](../../docs/META-PROTOCOL-REFERENCE.md) · [docs/HANDOFF-V2-ARCHITECTURE.md](../../docs/HANDOFF-V2-ARCHITECTURE.md) · [CODING_STANDARDS.md](../../CODING_STANDARDS.md) · [GLOSSARY.md](../../GLOSSARY.md)
> **跨板块物理边界**：板块一专职无头核心（`extension/transports/*`、`extension/features/*-workbench.mjs`、`extension/session*.mjs`、`extension/contract-adapter.mjs`、`extension/net-rules.mjs`、`extension/config/*.json`、`tests/*.test.mjs`）；板块二专职视图层（`ui-src/src/*` 与离线产物 `extension/ui-dist/*`）。

## 强制验收门禁（每个板块完成后必跑一轮 `dsh` 冷审验证）

每个板块（板块一各阶段 / 板块二 UI 改造 / Phase C 迁移）完成开发与本机统一门禁 `node scripts/check.mjs` 后，**必须额外执行一轮独立的 `dsh` 审查验证**，确认无回归、无越界、无脱敏或安全红线违例后才算该板块收口：

1. **本机统一门禁**（Node 24：`D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe`）：
   - 板块一纯核心：`node scripts/check.mjs --unit-only`（全量交付跑 `node scripts/check.mjs`）
   - 板块二 UI：`ui-src` 构建后运行全量 `node scripts/check.mjs`
2. **每板块收口必加一轮 `dsh` 独立验证**：
   - 调用本机 `D:\工具\deepseek harness\resources\runtime\cli\bin\dsh.cmd --profile headless`（或移交板块三 DeepSeek 审查对话），对照 `CODING_STANDARDS.md`、`docs/META-PROTOCOL-REFERENCE.md`、相关 ADR 与对应任务票验收标准做冷审；
   - 审核结论与修复项追加记录至对应任务票 `## Comments`。

## 执行顺序与任务票总览

| 阶段 | 票号 | 归属 | 状态 | 阻塞依赖 | 核心交付 |
| --- | --- | --- | --- | --- | --- |
| Step 0 | （已完成） | 板块一 | done | 无 | 整理 `docs/META-PROTOCOL-REFERENCE.md`、更新 `AGENTS.md` / `HANDOFF-V2-ARCHITECTURE.md` 入口、脱敏 `docs/FBSPIDER-REA-REPORT-v2.md` 恢复静态门禁全绿 |
| Phase A | [01](issues/01-in-extension-2fa-closure.md) | **板块一（主对话优先）** | `done` | 无 | 补齐 6 处漏接的插件内 2FA 闭环 + 内存挑战 TTL 过期/重开后「插件内重新触发验证」+ `dsh` 验证 |
| Phase A | [02](issues/02-transport-base-hardening.md) | **板块一（主对话）** | `done` | 无 | `parseJsonBody` 末片 `extensions.is_final` 合并与写回执非终态阻断 + `session-provider.mjs` 直切 `/latest/settings/` + 补齐 `graph.facebook.com` DNR 规则 + `dsh` 验证 |
| Phase A | [03](issues/03-ui-multiline-and-2fa-retrigger.md) | **板块二（UI 对话并行）** | `done` | 无（2FA 重触发按钮对接 `01` 约定接口） | BM/主页/像素 5 处指定 ID 输入升级多行 `<Textarea>` + `TaskQueuePanel` 接「重新获取验证码」按钮与去原生链接主文案 + `dsh` 验证 |
| Phase B | [04](issues/04-har-verification-m1-m6.md) | 真机抓包（已授权 CDP 9222） | `done` | 无 | 阶段 0 最小 HAR 验活完成（M0/M2/M3/M5/M6 实锤，M1/M4 按安全红线暂缓）+ `dsh` 验证 |
| Phase C | [05](issues/05-tier1-graph-migration-plan.md) | **板块一（主对话）** | `done` | 无（`02`、`04` 已完成） | 按 `ask-matt` 主流程推进已验活项（`inviteBmMember` / `cancelBmInvite` 迁 Graph REST + 清理 `EAAG` 无效回退 + ADR-0009 修订）+ `dsh` 验证 |
