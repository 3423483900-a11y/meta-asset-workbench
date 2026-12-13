# 上下文压缩 · BM 增加主页实测

## 环境
- 工程根：`D:\项目\meta资产管理`
- Chrome CDP：`http://127.0.0.1:9222`，目标页 target_id 前缀 `2FC7E81A…`（`latest/settings/pages?business_id={bm_id}`）
- 浏览器已登录操作员账号 `{uid}`；BM `{bm_name}` / `{bm_id}`
- 工具：REA MCP（CDP 观测 + Playwright 场景）；本机脚本 `cdp.ps1`（CDP 直连，不刷新）

## 已完成
1. 分支① 获取归属权：2FA（邮箱码）→ 校验 → `BizKitSettingsClaimPageMutation`（doc `27720923774230959`）成功。
   - 2FA 发码 `useTwoStepVerificationSendCodeMutation` / `27297512486584094`
   - 2FA 校验 `useTwoFactorLoginValidateCodeMutation` / `29046425138349150`
   - pageID：内部 `{page_internal_id_1}` ≠ profile URL id
2. 分支② 申请访问权限：同会话未再 2FA，弹「成功！你已共享公共主页 / 申请已自动获批」，page `{page_internal_id_2}`。
3. 契约落盘：[contracts.md](contracts.md)

## 未完成 / 欠账
- 分支② 的写入 mutation（friendly/doc_id/variables）**没抓到**（运行时关了网络录制）。
- 分支① 的 mutation 响应体为空（`getResponseBody` 返回 null），成功靠 UI 判定。

## 可复用脚本（`.scratch/bm-add-page/`）
- `cdp.ps1`
  - `-Action eval -ExpressionFile x.js`：只读执行
  - `-Action code-and-watch -Code <6-8位> -WaitMs 14000`：填码→点继续→抓 graphql 写入（返回 JSON）
- `notify-2fa.ps1`：右下角置顶弹窗（`FJ2FA_SECONDS`/`FJ2FA_EMAIL` 环境变量可调）
- `probe.js` / `probe2fa.js` / `verify.js`：页面状态探针

## 坑
- `.scratch` 与 `%TEMP%` 里 pwsh 写文件会被沙箱拒绝；写文件用 editor，落盘用 editor 工具或提升权限。
- `.ps1` 若含中文且无 BOM，`powershell -File` 会按 ANSI 读成乱码并炸语法；用 `-EncodedCommand`（UTF-16 base64）绕开。
- 场景（REA）每次都会 `goto start` 刷新页面，会打断 2FA 弹窗；续跑必须用 CDP，不能用场景。
- 2FA 弹窗按钮是 `input[type=submit]`，按文字「继续」匹配不稳。
- 首次敏感写必弹 2FA；同一会话后续写可能免验。

## 下一步（要补分支②契约时）
1. 换一个 BM 未持有的同类主页；
2. 全程用 `cdp.ps1`：点击菜单/填页/选权限/提交，`Network.enable` 常开；
3. 若弹 2FA → 弹窗提醒 → 收码 → `code-and-watch`；
4. 记录 `BizKitSettings*Access*Mutation` 的 friendly/doc/variables/响应。
