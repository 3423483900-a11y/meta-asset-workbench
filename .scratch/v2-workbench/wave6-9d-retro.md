# Wave 6–9D 收尾复盘（`#23`–`#40`）与 1.0 封版基线

> **复盘范围**：Wave 6（`#23`–`#27`）→ Wave 7（`#28`–`#30`）→ Wave 8（`#31`–`#32`）→ Wave 8.5（`#33`）→ Wave 8.6（`#34`）→ Wave 8.7（`#35`）→ Wave 9A–9D（`#36`–`#40`），共 18 张交付票。
> **前序复盘**：Wave 5 收口复盘见 [21-v2-retro-docs-and-gate-hardening.md](issues/21-v2-retro-docs-and-gate-hardening.md)。
> **脱敏声明**：本文档 100% 脱敏，仅含占位符、模块路径、错误码与脱敏统计指标，不含任何真实账号、BM、主页、邮箱、Cookie、Token、密码信封或验证码明/密文。

---

## 1. 复盘范围与 1.0 封版基线

| 维度 | Wave 5 收口基线（`#22`） | Wave 9D 1.0 封版基线（`#40`） | 净增量 / 结论 |
| --- | --- | --- | --- |
| **任务票闭环** | `#01`–`#22` 结项 | `#01`–`#40` 全部 `Status: done` | 新增 18 张票全部验收放行 |
| **静态门禁扫描** | 5 类扫描 `findings: 0` | 5 类扫描 `findings: 0` | 零 `doc_id` 硬编码、零契约漂移、零脱敏泄漏 |
| **单元测试** | `421/421` 通过 | `503/503` 通过（`fail 0` / `skip 0` / `cancelled 0`） | **`+82` 项核心回归断言** |
| **Chrome 隔离 QA** | `9/9` 通过（零请求、零脚本错误） | `9/9` 通过（`HTTP(S) 请求 0，脚本错误 0`） | 全量无外网隔离交互稳态通过 |
| **Browser Session 已验活契约** | `session-contracts.json` 基础读写 | **24 项读 + 16 项写**全量登记并真机验活 | BM 13/13、主页 8/8、受控 2FA 4/4 全解锁 |
| **三大业务域真机闭环** | 像素域通过，BM/主页待真机解锁 | **像素分享与广告账户分配 + BM 管理 + 主页批量授权（含插件内 6–8 位邮箱验证码闭环）** 全部真机 PASS | 窗口 B 终验归档于 [wave9c-live-e2e-pass.md](wave9c-live-e2e-pass.md)；操作员确认跳过可选 Step 10 复验直接进入收尾复盘与 1.0 封版 |

---

## 2. 做得最好、值得长期坚持的 4 项工程实践

1. **先纯被动 CDP 抓包 / 原生对照 / 公开前端源码核对，再改代码**
   - 坚持窗口 A（`127.0.0.1:9222`）与窗口 B（`127.0.0.1:9223`）职责分离，写操作严格锁定白名单测试 BM 与测试主页，严格遵守**绝不触碰真实广告账户**红线。
   - Wave 8.7 密码信封缺陷（`#35`）与 Wave 9C Step 7 `code: 4020001` 缺陷（`#39`）均通过纯被动 CDP 对照与前端代码机制定界一次命中根因，避免了“盲猜参数试错”引发账号风控。
2. **并行双轴 `/code-review`（Standards + Spec 独立审查）**
   - Wave 6（`#27`）、Wave 7–8.7（`#36`）、Wave 9（`#40`）三轮独立双轴审查连续截获常规功能单测难以覆盖的高危边界缺陷（如身份校验竞态、错误码透传被剥离、局部停止位掩盖账号全局熔断、跨挂载实例共享状态割裂）。
3. **统一门禁 + 零外网 9 组 Chrome 隔离 QA**
   - `node scripts/check.mjs --unit-only` 在约 2 秒内完成 5 类静态门禁 + 503 项单测，提供极高密度的反馈闭环；全量 `node scripts/check.mjs` 对 9 组 Chrome QA 强制断言 `HTTP(S) 请求 0，脚本错误 0`，杜绝真实网络泄露与控制台回归。
4. **严格总控 Hub / 执行窗口隔离**
   - 总控 Hub 专注规格拆票、双轴审查、真机故障定界与门禁核验，不直接编辑生产代码；所有生产变更按票下发并强制要求执行窗口以 Markdown 形式输出完整交付报告，全程可追溯、无上下文污染。

---

## 3. Wave 6–9D 踩坑根因与沉淀纪律（8 条核心教训）

1. **手写密码学原语缺 RFC 官方向量逐字节校验（`#35`）**
   - **现象**：`password-envelope.mjs` 中 Poly1305 素数模数曾误写，仅校验 `#PWD_BROWSER:5` 外层信封格式与长度时单测全绿，但真机发送给 Meta 服务端被拒。
   - **根因**：缺乏对 AEAD MAC 标签逐字节一致性的客观参照物。
   - **纪律**：任何手写密码学或编码原语必须引入官方 RFC（如 RFC 8439）标准测试向量与逐字节 MAC 校验，禁止只测“结构可解析”。
2. **验证码位数硬截断假设（`#39`）**
   - **现象**：Wave 9B 按常规认知将验证码硬限制为 `maxlength: '6'` 与 `/^\d{6}$/`，导致窗口 B 真机接收 8 位 `EMAIL` 验证码时发生输入截断并触发晦涩的 `code: 4020001`。
   - **根因**：未事先核对不同 2FA 渠道的码长分布。实机对照与 `TwoFactorLoginMethodWithCode.react` 证实：Meta `EMAIL` 验证码可达 8 位（`SMS`/`WHATSAPP`/`TOTP` 为 6 位），且 `codeLength: 8` 配合 `shared_prefs_data: null` 可直接放行（`is_code_valid: true`）。
   - **纪律**：面向外部协议的输入校验必须基于全渠道实测范围建模（`^\d{6,8}$`），禁止把单一渠道经验写死为硬截断。
3. **诊断白名单误删功能性平台错误码导致静默死代码（`#40`）**
   - **现象**：`two-step-verification.mjs` 中错 3 次锁死分支依赖 `TWO_STEP_REJECTED_META_CODES`（`1348092, 1348131, 1348029, 1348075`），但 `parseGraphqlResponse` 过滤剥离了相关字段，导致该逻辑在真机下成为静默死代码。
   - **根因**：白名单脱敏与业务错误码透传共用同一中间层，单测又绕过了原始 GraphQL `errors: [{ code }]` 响应。
   - **纪律**：所有依赖平台数字错误码分支的逻辑，必须以真实原始 GraphQL `errors` 载荷跑通全链单测；白名单脱敏仅裁剪敏感文本，不得抹除受控数字错误码。
4. **停止位合并顺序缺陷导致全局熔断被掩盖（`#40`）**
   - **现象**：`session.mjs` 先执行 `localStop ?? accountStop` 短路合并，再调用 `_filterStopForOperation(..., operation)`，导致局部 `SECURITY_CHALLENGE` 掩盖账号全局 `AUTH_EXPIRED` / `LOGIN_REQUIRED`。
   - **根因**：白名单豁免逻辑作用在合并之后而非作用域维度之内。
   - **纪律**：多作用域停止位合并必须先按各自作用域过滤再合并，且单元测试必须覆盖“局部挑战 + 账号级失效”复合态。
5. **多实例工作台闭包状态割裂与跨批次串味（`#40`）**
   - **现象**：`hydrateOpsQueues()` 与 `mount()` 共用缓存的 `openBatchQueue`，模块化局部闭包状态与重复 `queue.subscribe` 造成 Step 8 冗余切号重验与锁死后临时密码残留风险。
   - **根因**：视图级挂载生命周期与队列级运行态边界未对齐。
   - **纪律**：跨挂载共享的队列运行态必须按 `sessionSignal` 集中收纳、按 `batchId` 隔离（如 `Map<batchId, pageKey>`），并对队列事件订阅做 `WeakSet` 去重。
6. **Meta SSR 页面与 `i_user` Cookie 强耦合（`#40`）**
   - **现象**：Step 9 终态自动切回个人主号后，操作员再查看「管理员列表」时，`GET /settings/?tab=profile_access` 忽略 `&profile_id=` 查询参数、仅认 `i_user` Cookie，导致首次读取失败（Step 10）。
   - **根因**：Meta 个人主页设置页 SSR 依赖当前 Cookie 身份视角。
   - **纪律**：面对依赖 `i_user` 的 SSR 端点，实盘遭遇可重试 `READ_FAILED`（如 `invalid-response` / `dual-id-missing` / `scope-mismatch`）时在无批运行前提下自动 `switchPageProfile` 重试 1 次，并在抽屉关闭时非阻塞恢复个人主号视角。
7. **BizKit / RelayModern `@defer` NDJSON 分片、顶层 `edge.*` 与权威自身识别（`#31`/`#33`/`#34`）**
   - **现象**：BizKit 分页响应采用多段 NDJSON `@defer` 流式补丁且部分字段位于 `edge.*` 而非 `node.*`；BM 成员列表中依赖普通数字 ID 易误判当前账号。
   - **纪律**：传输解析基座统一支持 NDJSON 多段合并与 `edge.*` 兼容；BM 自身防误删必须以 `readSelfBusinessUsers` 返回的 `BusinessUser.id` 为权威基准。
8. **异步 `await` / `fetch` 后身份与修订号复核（`#36`/`#40`）**
   - **现象**：跨微任务或网络请求返回后，账号可能已切换或会话已失效，若直接写入短时缓存或消费纯内存 Vault 会造成跨身份污染。
   - **纪律**：所有异步 `await` / `fetch` 返回后、写缓存或消耗挑战记录前，必须二次核验 `signal?.aborted`、`getCurrentUserId()`、`revision()` 与 `beforeSend`。

---

## 4. 现存文档漂移与轻量静态门禁落地点（Ticket `#41`）

经核对当前仓库文档与 `scripts/check.mjs`，识别出以下低风险、纯文档与静态扫描层面的漂移缺口，统一收口至 [Ticket #41](issues/41-wave9-retro-1-0-docs-and-gate-hardening.md)（**严禁修改 `extension/` 与 `qa/` 下任何文件**）：

1. **文档同步**：
   - `docs/HANDOFF-V2-ARCHITECTURE.md`：补全 Wave 9B–9D 插件内 6–8 位验证码抽屉（`ui/verification-drawer.mjs`）、`manifest.json` 的 `cookies` 权限说明、`two-step-verification.mjs` 的 6–8 位与 `sessionAuthRuntime`/Vault 生命周期口径、以及新增单测文件名索引。
   - `README.md`：同步 1.0 能力描述（主页「投放资格」、插件内 6–8 位验证码校验与多渠道切换、验过自动原样重试、终态自动切回个人主号与管理员列表视角自愈）。
   - `docs/agents/live-capture-playbook.md`：沉淀纯被动 CDP 脱敏监听纪律（窗口 A `9222` / 窗口 B `9223`、严禁触碰广告账户）、`@defer` NDJSON / `edge.*` 核对要点、`2136001` 脱敏字段采集规范及 §6 `encrypted_context` / `shared_prefs_data` 零泄漏复核项。
   - `docs/agents/domain.md` & `CODING_STANDARDS.md`：对齐 `ADR-0007` 2026-12 Wave 9B–9C 修订口径，更新 §1.3 超 1,500 行 / 50 KB 大模块实测清单，并沉淀上述 8 条 Wave 6–9D 防回归工程判断规范。
2. **静态门禁加固（`scripts/check.mjs` + `tests/check-gate.test.mjs`）**：
   - 在 `scanSecretLeaks()` 新增 `secret-two-step-encrypted-context` 与 `secret-two-step-shared-prefs` 两条防泄漏规则（放行 `@opaque_context@` / `@opaque_shared_prefs@` / `{...}` 占位符与 `null`，预先全仓扫描确认 **0 误报**），并补齐正反例单测。

---

## 5. 1.0 后置技术债（Backlog，明确不阻塞 1.0 封版）

以下事项有意保留至 **1.0 正式封版之后**处理，避免在终验全绿阶段引入不必要的回归面：

1. **超 1,500 行 / 50 KB 大模块架构拆分（`/improve-codebase-architecture`）**：
   - 实测当前超标模块共 6 个：
     - `extension/transports/bm-session-transport.mjs`（`3,541` 行 / `121.5 KB`）
     - `extension/features/bm-workbench.mjs`（`3,103` 行 / `111.8 KB`）
     - `extension/meta-session-transport.mjs`（`2,683` 行 / `98.4 KB`，V1 冻结）
     - `extension/features/page-workbench.mjs`（`2,540` 行 / `88.8 KB`）
     - `extension/transports/page-session-transport.mjs`（`2,081` 行 / `74.2 KB`）
     - `extension/features/bm-management.mjs`（`1,517` 行 / `50.3 KB`）
   - 计划按业务子域拆分为深模块并抽取 `session-base.mjs` 公共逻辑。
2. **`extension/manifest.json` 名称与描述对齐（可选 1.1 体验项）**：
   - 当前 `name` / `description` 仍保留 V1「像素资产工作台」字样，后续如需更名需同步核对 Chrome QA 驱动选择器依赖。
3. **测试环境人工随手清理提醒（非阻塞）**：
   - 窗口 B 测试主页 P2 若仍遗留 Wave 9C 实测发送的 1 条待接受测试邀请，操作员可在 Meta 原生主页设置随时手动撤销。
