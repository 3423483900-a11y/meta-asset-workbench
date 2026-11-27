# 接口复放用于脱敏样本的离线验证

状态：本轮原型的工作边界。独立扩展标签页的在线通信能力待实测。

用团队有权访问的资产，在 Meta 正常界面手动操作，记录动作前后可见的资产、权限、状态和分页证据。把观察结果整理为脱敏样本，在离线原型复放「待接受」「权限不足」「返回下一页」等响应，验证产品判定。

在线可行性另用 Meta 支持的授权接口做最小只读验证。在独立标签页中若只观察到网页私有请求、网页会话令牌依赖或来源校验拒绝，就将对应能力记为未验证或受限。离线复放成功只能证明判定逻辑。参考 [Meta 像素分享指南](https://developers.facebook.com/docs/business-management-apis/business-asset-management/guides/business-pixel-sharing/) 和 [Chrome 扩展跨来源请求说明](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests)。
