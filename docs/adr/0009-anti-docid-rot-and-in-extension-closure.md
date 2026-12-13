# 三层抗 doc_id 腐烂与插件内无缝验证闭环传输架构

状态：accepted（演进并部分修订 ADR-0002、ADR-0005 与 ADR-0007）。

## 背景与冲突点

V2 1.0 在 Browser Session 通道中有 18 项契约依赖静态外置 `doc_id`（[ADR-0002](0002-operation-identifiers.md)），Meta 前端发版后易出现 `doc_id` 腐烂失效。同时，原有实现将单次高敏写触发的 `2136001`（`SECURED_ACTION`）等同于登录失效写入账号级全局停止位，导致只读资产列表拉取也被连带锁死，并在页面顶栏裸露内部协议错误串（如 `HTTP 200 · 2136001`）；此外，像素接收（[ADR-0005](0005-browser-session-bizkit-dataset-semantics.md) 决策 A.4）、**BM** 增加**广告账户**、**公共主页**移除个人管理员与**合作 BM** 仍存在跳回 Meta 原生页的断头路。

## 决策内容

### 1. 三层抗 `doc_id` 腐烂架构

1. **第 1 层（Graph REST 优先减面）**：在 Browser Session 通道内，凡一方会话令牌（`EAAG` / `EAAB` / `EAAI`）经 Graph REST 或稳定非 `doc_id` 端点可等价完成的业务读写（如 **BM** 成员邀请与查询、**广告账户**增删等），优先采用无 `doc_id` 策略，压缩私有 GraphQL 暴露面；Browser Session 与 Official Graph 双通道保持严格隔离。
2. **第 2 层（运行时 Bundle 动态嗅探自愈）**：对必须保留 GraphQL 的操作，建立独立自愈模块 `docid-self-heal.mjs`。当检测到 `doc_id` 失效报错或触发协议自检时，以不带凭证（`credentials: 'omit'`）方式读取对应静态脚本资源，按稳定 `friendlyName`（`*_facebookRelayOperation`）提取现网纯数字 `doc_id`，经退役黑名单（`RETIRED_DOC_IDS`）与格式校验后写入本地覆盖存储键 `meta.workbench.contract-overrides.v1` 并受控重试 1 次；源码继续严守零硬编码 `doc_id`。
3. **第 3 层（契约覆盖热导入兜底）**：支持导入或重置本地校验后的契约覆盖 JSON，无需重新打包扩展即可应急修复。

### 2. `2136001` 读写隔离与插件内无缝闭环（修订 ADR-0007）

1. **只读不连坐**：`2136001` 仅代表高敏写操作的步进验证要求，严禁阻断 `listBusinesses`、`listPages`、`listPixels` 等只读查询；仅 `AUTH_EXPIRED` 与 `LOGIN_REQUIRED` 阻断全量读写。
2. **就地验码与脱敏提示**：写操作触发 `2136001` 时，直接在当前操作流程内平滑唤起人工 6–8 位数字验证码核验，验过自动清理挑战暂停位并续跑被拦项；面向操作员的界面提示一律使用纯中文业务表述，严禁裸露内部操作名、HTTP 状态码与平台数字码（底层白名单诊断照常记录）。
3. **全面插件内闭环（修订 [ADR-0005](0005-browser-session-bizkit-dataset-semantics.md) 决策 A.4）**：补齐 **BM** 增加**广告账户**、**公共主页**移除个人管理员与**合作 BM**，并在现网验活 B 端接收契约后废除 `acceptAgreement` 的 `NATIVE_ACCEPT_REQUIRED` 原生页引导，仅在账号 Checkpoint 封停或 WebAuthn 硬件通行密钥物理不可代签时保留最终账号检查提示。

## 后果

- 正常业务闭环全部在插件内完成，不再因单次写验证锁死全局只读视图。
- 源码仍保留 `doc_id` 零硬编码与脱敏诊断红线，动态自愈覆盖仅允许经校验的纯数字 ID。

## 2026-12-12 V2.2 Phase C 修订（Tier 1 Graph REST 落地与 M0–M6 诚实边界）

基于阶段 0 真机最小验活证据（见 `.scratch/v22-protocol-2fa-graph/issues/04-har-verification-m1-m6.md`）：

1. **Browser Session 专属 `graph.facebook.com` 深模块**：新增 `extension/transports/bm-graph-member-transport.mjs` 承载 `callWebGraph`（`https://graph.facebook.com`、`credentials: 'include'`、表单 `access_token`、DNR 规则 `1005`、异步前后身份二次复核与白名单诊断），与 Official Graph `v24.0`（`extension/graph-transport.mjs`）严格双通道硬隔离，零跨通道降级或混用。
2. **已实锤迁移项**：
   - `inviteBmMember`：`EMPLOYEE` 经 `POST https://graph.facebook.com/v25.0/{bmId}/business_users`（`EAAI`）提交并识别 `PENDING_INTEGRITY_REVIEW`；`ADMIN` 因阶段 0 未实测 Graph 路径，通过 `constants.graphRoles: ["EMPLOYEE"]` 诚实保留在已验活 BizKit GraphQL 路径直至补齐可逆 `ADMIN` 实测；
   - `cancelBmInvite`：经 `POST https://graph.facebook.com/v19.0/{pendingInviteId}`（`method=delete`、`EAAB`）提交，严校验 `success === true` 与写后回查消失，彻底移除对 `9598002093655175` 的依赖。
3. **清理 `EAAG` 无效回退**：M0 实锤 `/latest/settings/` 不再内嵌 `EAAG`，已从 `session-contracts.json` 常规读写契约与 `bm-session-transport.mjs` 默认回退中移除 `EAAG`（保留 `getBusinessSettingsSession` 提取 `fb_dtsg`/`lsd`）。
4. **明确暂缓项与只读边界**：`removeBmAdAccount`（M1）与 `removeBmMember`（M4）因白名单 BM 内无专用可销毁测试资产暂留 BizKit 路径；M5 `/{pixelId}/shared_agencies` 仅作只读辅助线索，不替代 ADR-0005 权限互证；M6 保守维持 `assetFilters: {}` 基线。
