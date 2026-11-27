# 真实模式引入浏览器会话传输通道

状态：V1 真实模式双通道并行架构。

## 背景与冲突说明

既有 [ADR-0001](0001-observation-and-replay.md) 与 [ADR-0002](0002-operation-identifiers.md) 将线上真实配置限定为官方 `https://graph.facebook.com/` 公开接口及 OAuth Bearer 授权，不依赖 `declarativeNetRequest`、浏览器 Cookie、`fb_dtsg` 或网页私有 `doc_id`。

然而，Meta 跨 BM 像素分享在平台侧仍属灰度能力，官方 BM 网页前端「指定合作伙伴」按钮默认置灰，且纯公开 OAuth 接口与固定五项契约无法覆盖 V1 完整工作台所需的所有读取与写入路径。因此，本决策记录与上述两份 ADR 的差异及调整理由。

## 决策内容

1. **双通道兼容**：保留既有 `https://graph.facebook.com/v24.0` 官方 OAuth 通道（`config/live-reads.json`、`config/live-writes.json`、`runtime-config.mjs`）完全不变；在真实模式未手配 `pixel.workbench.graph.v1` 且检测到浏览器 `c_user` Cookie 时，自动切换至 **Browser Session 真实通道**。
2. **最小范围动态请求头规则**：通过 MV3 `declarativeNetRequest` 动态规则为 `business.facebook.com`、`www.facebook.com`、`adsmanager.facebook.com`、`adsmanager-graph.facebook.com` 补齐所需的同源/同站 `Origin`、`Referer` 与 `Sec-Fetch-Site` 请求头。所有规则显式绑定 `initiatorDomains: [chrome.runtime.id]` 与 `resourceTypes: ["xmlhttprequest"]`，不干扰用户打开的 Facebook 网页标签页。
3. **纯内存会话凭证**：从当前登录会话提取并按 `c_user`（及 `c_user:bmId`）隔离缓存 `EAAI`、`EAAB`、`EAAG`、`fb_dtsg`、`lsd`、`jazoest`。任何会话令牌严禁落盘至 `localStorage`、`chrome.storage.local`、批次进度或交接日志。
4. **延续外置契约与线上铁律**：Browser Session 通道的全部操作声明外置于 `extension/config/session-contracts.json`（`version: 1`），继续经由 `ContractTransportAdapter` 与 `WorkbenchSession` 统一校验与限流/失效熔断；跨端核对严格采用界面业务编号（`P1`/`C1`），分页严格以 `page_info.has_next_page === true` 为唯一续页条件，伙伴列表空命中不用于判定外部 BM 不存在。
