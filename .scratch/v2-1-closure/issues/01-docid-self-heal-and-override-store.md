# 01 三层抗 doc_id 腐烂自愈、覆盖存储与 BM 邀请 Graph 减面

Status: ready-for-agent

## 范围与目标

落地 [ADR-0009](../../../docs/adr/0009-anti-docid-rot-and-in-extension-closure.md) 的三层抗 `doc_id` 腐烂传输架构：

1. 新建深模块 `extension/transports/docid-self-heal.mjs`：
   - 读写 `chrome.storage.local` 覆盖键 `meta.workbench.contract-overrides.v1`（存储读写抛错 fail-closed 返回 `CONFIG_UNAVAILABLE`）；
   - 校验并拒绝非纯数字 `docId` 与 `RETIRED_DOC_IDS` 黑名单中的条目；
   - 支持导入/重置外部契约覆盖 JSON；
   - 提供静态 JS Bundle 解析器：当 GraphQL 报 `doc_id` 失效（如 query/document not found）时，使用 `credentials: 'omit'` 拉取静态脚本文本，按唯一 `friendlyName`（如 `<friendlyName>_facebookRelayOperation`）提取现网最新纯数字 `docId` 写入本地覆盖并受控重试 1 次（源码零硬编码 `doc_id`）。
2. 在 `extension/contract-adapter.mjs` 中支持叠加本地覆盖配置（同时保持 `scripts/check.mjs` 静态漂移/硬编码门禁全绿）。
3. 为 `inviteBmMember`（`extension/transports/bm-session-transport.mjs`）补齐 `"strategy": "graph"` 支持（`POST /{bmId}/business_users`，优先 `EAAG`/`EAAB` 会话令牌并严格校验回执），为无 `doc_id` 减面打通通路。
4. 新增单元测试 `tests/v21-docid-self-heal.test.mjs`。

## 验收命令

- `node scripts/check.mjs --unit-only` 退出码 `0`

## Comments

- **2026-12-08（Wave 1 · Protocol & 2FA Engineer）**：已完成 `#01` 实施与验证：
  - 新增深模块 `extension/transports/docid-self-heal.mjs`，实现 `meta.workbench.contract-overrides.v1` 读写/导入/重置（存储异常 fail-closed 返回 `CONFIG_UNAVAILABLE`）、纯数字与 `RETIRED_DOC_IDS` 校验、`credentials: 'omit'` 静态 JS Bundle 拉取与 `friendlyName` 唯一 `docId` 提取及受控单次重试。
  - 更新 `extension/contract-adapter.mjs` 与 `extension/environment.mjs`，支持本地覆盖叠加及 `inviteBmMember` `"strategy": "graph"` 契约校验；在 `extension/transports/bm-session-transport.mjs` 完善 `inviteBmMember` 的 `graph` 策略（优先 `EAAG`/`EAAB` 并严格校验数字回执 `id`）。
  - 新增 `tests/v21-docid-self-heal.test.mjs`，全量运行 `node scripts/check.mjs --unit-only` 通过（静态门禁 5/5 PASS，单元测试 512/512 PASS，fail 0，skip 0）。
