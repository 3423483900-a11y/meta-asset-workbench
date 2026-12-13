# 03 新增精简 CODING_STANDARDS.md 与现网抓包手册 live-capture-playbook.md

Status: ready-for-agent

## 背景与目标

V1 复盘暴露出两类高成本工程教训：一是 `extension/meta-session-transport.mjs` 单文件膨胀至近 90KB，若 V2 继续向其中堆砌 BM 与主页逻辑将难以维护；二是历史静态分析拿到的 `doc_id` 在现网极易失效（如 ADR-0005 中 `24040566188906095` 已失效）。本任务在仓库建立两份精简、高信号、可直接约束 V2 开发与抓包的工程规范文档。

## 具体交付物

1. **新增根目录 `CODING_STANDARDS.md`**（控制在 80–120 行内，条款可执行、可审查）：
   - **按业务域拆分模块**：V2 起严禁向 `extension/meta-session-transport.mjs` 继续堆砌新业务；按「公共会话请求基座 / 像素域 / BM 域 / 主页域」拆分传输与业务模块，保持单文件职责单一。
   - **禁止 handler 裸 `throw` 吞诊断**：所有 `ContractTransportAdapter` 传输 handler 不得直接抛出未捕获异常导致错误码与阶段信息丢失；必须归一化为标准 `Failure`（`{ ok: false, code, message, retryAt? }`），并在返回前写入 `session-diagnostics.mjs` 白名单事件。
   - **双通道严格隔离与 fail-closed**：Browser Session 与 Official Graph 双通道严格隔离，共享统一操作名与业务返回值结构，但不得跨通道隐式降级或混用凭证；读取本地配置存储抛错时必须报告配置故障并停用操作，严禁当作「无配置」静默切换通道。
   - **契约与领域红线**：所有 `doc_id` 外置配置零硬编码；分页严格遵循 `page_info.has_next_page === true`；业务编号与内部对象编号（`P1 ↔ OBJ1`、主页 Profile ID ↔ 内部 Page ID）强制五项互证；会话凭证与密码严禁流入日志、批次或诊断摘要。
2. **新增 `docs/agents/live-capture-playbook.md`**：
   - **先验活再写代码铁律**：引用 ADR-0005 教训，规定任何新 GraphQL `doc_id` 在写入 `session-contracts.json` 与业务代码前，必须先通过 1 次最小只读或受控测试 HAR 验证现网可用。
   - **DSH 单目标 15 行抓包提示词标准模板**：固化允许操作的唯一测试 BM / 资产白名单声明、遇登录失效/2FA/风控立即停手规则、以及仅输出脱敏契约摘要的要求。
   - **即删 HAR 与零凭证复核清单**：提取脱敏摘要后必须立即永久删除原始 HAR/转储文件，并在提交前通过静态脱敏扫描验证零真实 Cookie/Token/邮箱/真实数字 ID 残留。

## 工程边界与约束

- 文档须精炼、条目化、可执行，避免空泛说教；
- 示例中出现的所有 ID、邮箱、凭证必须 100% 使用脱敏占位符（如 `{bm_id}`、`@token@`），不得触发后续静态脱敏扫描告警；
- 不改动任何代码文件。

## 验收条件

1. 根目录 `CODING_STANDARDS.md` 已创建，篇幅精简（约 80–120 行）且完整覆盖：按业务域拆模块不再堆砌 `meta-session-transport.mjs`、禁止 handler 裸 `throw` 吞诊断、双通道严格隔离、以及 `doc_id`/分页/编号/凭证红线。
2. `docs/agents/live-capture-playbook.md` 已创建，完整包含：先抓 1 次最小 HAR 验活铁律、DSH 单目标 15 行抓包提示词模板、以及提取摘要后即删 HAR 的复核清单。
3. 若 01 已就绪，运行 `node scripts/check.mjs --static-only` 退出码为 `0`（无脱敏误报或违规）。

## Comments

- **2026-12-01**：已完成两份工程规范文档交付（未改动任何代码文件）：
  1. 新增根目录 [CODING_STANDARDS.md](../../../CODING_STANDARDS.md)（82 行）：覆盖冻结 `extension/meta-session-transport.mjs` 并按「公共会话请求基座 / 像素域 / BM 域 / 主页域」拆分模块、禁止 handler 裸 `throw` 吞诊断与写入 `extension/session-diagnostics.mjs` 白名单、双通道严格隔离与 `CONFIG_UNAVAILABLE` / 未知态 fail-closed、`doc_id` 零硬编码与退役黑名单、严格分页判据、五项编号互证、串行队列与四级范围熔断、以及凭证纯内存隔离与「记住密码」受控例外。
  2. 新增 [docs/agents/live-capture-playbook.md](../../../docs/agents/live-capture-playbook.md)（82 行）：引用 ADR-0005 教训确立「先抓 1 次最小 HAR 验活再写代码」铁律，固化严格 15 行的 DSH 单目标抓包提示词模板、100% 脱敏契约摘要示例与即删 HAR 零凭证复核清单。
  3. 核验结果：两份文档相对路径缺失数为 `0`，脱敏正则扫描（Cookie/Token/加密密码/Bearer/邮箱特征）命中数为 `0`；`scripts/check.mjs` 尚未创建（任务票 01 待实施），待 01 落地后补跑 `node scripts/check.mjs --static-only`。
