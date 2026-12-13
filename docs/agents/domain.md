# 领域文档

本项目共用一份术语表和一个架构决策目录。

- 分析代码前，阅读根目录的 `GLOSSARY.md`，并查阅 `docs/adr/` 中与当前任务相关的架构决策记录（ADR）。相应文件尚未建立时，直接继续工作。
- 在任务标题、规格、设计提案和测试名称中使用术语表里的名称。发现缺失的领域概念时，由 `/domain-modeling` 在含义明确后补入术语表。
- 提案与已有决策冲突时，引用对应的 ADR，说明冲突点以及重新讨论的理由。

## 架构决策索引（ADR-0001 – ADR-0011）

- [ADR-0001](../adr/0001-observation-and-replay.md)：脱敏样本离线复放与独立验收边界
- [ADR-0002](../adr/0002-operation-identifiers.md)：操作标识（`doc_id`）外置与业务规则解耦
- [ADR-0003](../adr/0003-serial-queue.md)：单批次串行执行与 2–5 秒随机间隔
- [ADR-0004](../adr/0004-browser-session-transport.md)：真实模式双通道并行与纯内存会话凭证
- [ADR-0005](../adr/0005-browser-session-bizkit-dataset-semantics.md)：Browser Session 通道 BizKit 数据集语义与只读口径
- [ADR-0006](../adr/0006-v2-shell-and-multi-scope-serial-queue.md)：V2 四入口默认留白壳层与多作用域分级串行队列
- [ADR-0007](../adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md)：公共主页双轨编号五项互证与 2FA 遇闸即停边界
- [ADR-0008](../adr/0008-local-password-envelope-and-controlled-remember-exception.md)：纯本地密码信封加密与「记住密码」受控例外
- [ADR-0009](../adr/0009-anti-docid-rot-and-in-extension-closure.md)：三层抗 `doc_id` 腐烂与插件内无缝验证闭环传输架构
- [ADR-0010](../adr/0010-monochrome-product-shell-and-scoped-ops-records.md)：纯黑白灰去工程化产品壳层、模块切割操作记录与视图分页边界
- [ADR-0011](../adr/0011-shadcn-offline-view-layer-and-zero-explanatory-copy.md)：视图层 shadcn/ui 离线编译架构、底层核心零触碰与零解释性注释文案铁律

## 工程验收规则

**业务编号与对象编号。** 列表筛选、跨端比对、去重和写后回查使用字符串形式的业务编号，像素记为 P1，广告账户记为 C1。OBJ1、C1_OBJ 来自详情对象。只有账号、BM、资产类型、业务编号及对象编号五项都与已知映射相符，才可在该身份下用对象编号读取详情。缺少业务编号时显示「身份待核实」。用“同一资产两类编号不同”和“不同账号有同名资产”审查匹配逻辑。公共主页同样遵循双轨编号五项互证（主页公开编号 ↔ 主页内部编号，BM 增加主页须完成 3 跳只读解析且严禁将外部 Profile ID 充当内部 Page ID 透传写入）。[资产列表与映射](../../extension/features/asset-list.mjs) · [ADR-0007](../adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md)

**分页与否定结论。** 对工作台的标准列表响应，唯一续页判据是 `page_info.has_next_page === true`，且须有非空、尚未用过的游标。`false` 即结束当前查询，即使 `end_cursor` 非空。传输层负责将各来源的原生分页归一化。缺标志、续页信息矛盾、游标重复或任一页失败时保留已读行，标记「完整性未知」。在当前身份、目标和筛选范围都明确且所有页完整时，空结果才支持该范围内查无；伙伴列表查无不能判定外部 BM 不存在。确认整份协议须从未筛选的首页读至末页。[列表测试](../../tests/asset-list.test.mjs)

**两条真实通道的业务边界。** 工作台统一通过 `ContractTransportAdapter.availability/execute` 调用稳定的业务操作名。官方 Graph 和 Browser Session 各自负责传输与字段归一化，UI、队列和状态机消费相同的业务结果。操作须绑定本轮已核实的身份和通道；配置读取失败、权限不足或结果不明时，停止该动作，不跨通道补发。用同一业务样本验证两个来源对“明确存在、明确缺少、证据未知”的判定。配置声明、HTTP 成功和真实业务回查各自代表不同证据。[适配器](../../extension/contract-adapter.mjs) · [ADR-0002](../adr/0002-operation-identifiers.md) · [ADR-0004](../adr/0004-browser-session-transport.md)

**身份与持久化。** 批次和暂停记录的范围为 `mode + accountId + bmId`（V2 扩展为 `mode + accountId + scopeId`，支持具体 `bmId`、账号级作用域 `ACCOUNT` 与个人主页作用域 `PERSONAL`）。Browser Session 的 `accountId` 取与当前账号核验一致的 `c_user`；官方 Graph 使用其独立核实的账号编号。A/B 是工作角色。批次键在身份范围后再加操作种类和批次编号。重开后须核对原账号和 BM（或对应作用域），人工继续或放弃未发项；其他身份可新建批次。写前落盘，已发但无回执的项先回查。批次、日志和验收资料只保存必要的业务编号和状态，浏览器会话凭证与 BM 接入邀请 `token` 不得写入持久化存储。主页个人批量授权的「记住密码」作为「凭证不落盘」规则的唯一显式受控例外：仅限操作员主动勾选后写入独立私有键、支持一键清除，且严禁流入批次记录、本地脱敏变更流水或诊断摘要。[会话范围](../../extension/session.mjs) · [批次持久化](../../extension/batch-queue.mjs) · [ADR-0006](../adr/0006-v2-shell-and-multi-scope-serial-queue.md) · [ADR-0008](../adr/0008-local-password-envelope-and-controlled-remember-exception.md)

**按故障影响范围停发。** 同批同一时刻只发一项，像素类相邻提交间隔 2–5 秒；V2 高敏权限写操作（BM 成员邀请、移除管理员、BM 增加主页与主页个人批量授权）执行分级串行节流（间隔 5–12 秒、单批 ≤ 15 项）。处理结果须说明“谁受影响、哪些项已经发出、凭什么可以恢复”。遇 Meta 账号级 2FA 或 `2136001` 一律触发账号级安全熔断并默认引导前往原生页完成验证；仅对已核验的受控人工 6–8 位数字验证码渠道（`EMAIL`/`WHATSAPP`/`SMS`/`TOTP`，零落盘、错 3 次硬熔断）放行插件内人工验码闭环与验后原样重试，`PASSKEY`/CAPTCHA/Checkpoint 一律 fail-closed 降级 Meta 原生页（见 [ADR-0007](../adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md) 2026-12 Wave 9B–9C 修订）。[ADR-0003](../adr/0003-serial-queue.md) · [ADR-0006](../adr/0006-v2-shell-and-multi-scope-serial-queue.md) · [ADR-0007](../adr/0007-page-dual-id-and-2fa-fail-closed-boundary.md)

| 证据范围 | 批次动作 |
| --- | --- |
| 单项明确失败，或已发但结果未知 | 前者标记失败并继续；后者保留「结果待核验」，重试前回查同一项。 |
| 目标 BM 明确不存在，或目标广告账户明确不可用 | 目标 BM 查无时停发到该目标，保留未发项供修正。账户级错误只跳过该账户的后续项，其余账户继续。 |
| 来源 BM 分享受限 | 暂停该来源的分享。核实限制解除后由操作员继续。 |
| 登录失效、平台限流或安全验证 | 暂停同一身份下的业务提交，保留各项进度。遵守平台的最早重试时间，重新核验身份后手动恢复。 |

上述规则是评审和验收标准。V1 当前实现与这些标准之间已查明的差距见 [V1 阶段复盘](../V1-RETRO.md)。
