# 06 像素共享插件内直接接收闭环（修订 ADR-0005）

Status: ready-for-agent

## 范围与目标

落地 [ADR-0009](../../../docs/adr/0009-anti-docid-rot-and-in-extension-closure.md) 对 [ADR-0005](../../../docs/adr/0005-browser-session-bizkit-dataset-semantics.md) 决策 A.4 的修订，消除像素接收环节对 Meta 原生页的跳转依赖：

1. 经测试窗口 A 最小只读/受控验活确认 Browser Session 接收方接受共享/条款确认的真实写契约，外置登记至 `extension/config/session-contracts.json`。
2. 新建深模块 `extension/transports/pixel-accept-transport.mjs`（不向 `extension/meta-session-transport.mjs` 堆砌新代码），实现插件内直接接收与写后权限回查。
3. 更新 `accept-workbench.mjs` 与 `pixel-management.mjs`：移除正常业务流下的 `NATIVE_ACCEPT_REQUIRED` 原生页跳转横幅，支持在「待接受核验」抽屉内一键直接接收并实时回查权限至「已具备权限」。
4. 新增单元测试 `tests/v21-pixel-direct-accept.test.mjs`。

## 验收命令

- `node scripts/check.mjs --unit-only` 退出码 `0`

## Comments

- **2026-12-08（Wave 3 实施与验收）**：
  - 已通过测试窗口 A（`127.0.0.1:9222`）只读核对 `fbspider.com` 静态 JS Bundle（`index.bd759f72.js` 与主包），外置更新 `extension/config/session-contracts.json` 的 `writes.acceptAgreement` 为 Graph REST `POST /{agreementId}`（`request_status=APPROVE`）并复用 `BizKitSettingsBusinessAssetsListPaginationQuery` / `BizKitSettingsAssetStatusBannerQuery` / `BizKitSettingsPendingAssetNoticeQuery` 执行写后回查。
  - 新建深模块 `extension/transports/pixel-accept-transport.mjs`（由 `extension/meta-session-transport.mjs` 委托调用），实现插件内直接接收与写后真实协议状态及逐像素权限回查（未确认生效一律返回 `RESULT_UNKNOWN`）。
  - 更新 `extension/contract-adapter.mjs`、`extension/features/pixel-workbench.mjs` 与 `extension/features/pixel-management.mjs`：移除正常业务流下的 `NATIVE_ACCEPT_REQUIRED` 原生页跳转横幅，支持在「待接受核验」抽屉内一键直接接收并实时回查权限至「已具备权限」。
  - 新增单元测试 `tests/v21-pixel-direct-accept.test.mjs` 并同步更新受影响旧测试，全量运行 `node scripts/check.mjs --unit-only` 通过（527/527 全部通过，静态门禁 0 告警，退出码 `0`）。
