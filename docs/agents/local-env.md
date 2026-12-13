# 本机环境与回归校验约定

本文档记录在 Windows 开发机上执行单元测试、静态门禁与隔离 Chrome QA 时的可执行文件定位、环境变量覆盖及沙盒边界。

## 1. 本机 `node.exe` 查找与调用方式

当前 Agent 终端默认 `PATH` 中可能未包含 `node`。执行任何 `node` 命令前，按以下顺序定位 `node.exe`：

1. 检查默认 `PATH`：
   ```powershell
   Get-Command node -ErrorAction SilentlyContinue
   ```
2. 本机已验证的 Node.js 24 路径（可直接调用，`v24.21.0`）：
   ```text
   D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe
   ```
3. 其他常见 Windows 安装位置（按需回退排查）：
   - `C:\Program Files\nodejs\node.exe`
   - `%LOCALAPPDATA%\Programs\nodejs\node.exe`
   - `nvm` / `fnm` / `volta` 托管目录

在 PowerShell 会话中推荐直接调用绝对路径或仅在当前会话临时前置 `PATH`：

```powershell
$NodeExe = 'D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
& $NodeExe -v
```

> [!NOTE]
> `scripts/check.mjs` 内部通过 `process.execPath` 启动子进程（单元测试与 9 组 Chrome QA），因此只要外层用目标 `node.exe` 启动 `scripts/check.mjs`，子进程无需依赖全局 `PATH` 中的 `node`。

## 2. Chrome 路径与 `CHROME_PATH` 覆盖

`qa/chrome-driver.mjs` 默认读取系统标准安装位置的桌面版 Chrome：

```text
C:\Program Files\Google\Chrome\Application\chrome.exe
```

本机已验证版本为 `157.0.8103.80`。如果 Chrome 安装在其他位置（例如便携版或自定义盘符），运行 QA 前通过 `CHROME_PATH` 环境变量覆盖：

```powershell
$env:CHROME_PATH = 'D:\path\to\chrome.exe'
```

## 3. Windows 沙盒边界（`BypassSandbox: true` 规则）

在 Windows Agent 沙盒环境下运行回归命令时，严格遵守以下沙盒划分：

| 校验类型 | 沙盒设置 | 原因说明 |
| --- | --- | --- |
| `node scripts/check.mjs --static-only` | **标准沙盒**（`BypassSandbox: false`） | 仅读取仓库内源码、配置与文档，无外部进程与端口需求。 |
| `node scripts/check.mjs --unit-only` | **标准沙盒**（`BypassSandbox: false`） | 仅运行静态扫描与 `node:test` 内存/夹具单元测试，应在沙盒内优先运行。 |
| `node --test "tests/*.test.mjs"` | **标准沙盒**（`BypassSandbox: false`） | 全量单元测试均不启动真实浏览器或访问外网。 |
| `node scripts/check.mjs`（默认全量） | **必须** `BypassSandbox: true` | 全量模式包含 9 组隔离 Chrome QA。 |
| `node qa/chrome-*.mjs`（任意单组 QA） | **必须** `BypassSandbox: true` | `qa/chrome-driver.mjs` 需在 `%TEMP%\pixel-chrome-qa-*` 创建临时用户配置、拉起桌面 `chrome.exe --headless=new` 并通过 `--remote-debugging-pipe` 通信，Windows 沙盒会阻断浏览器子进程与临时配置/调试通道。 |

## 4. 日常标准校验命令与退出码判据

所有命令均在仓库根目录（`d:\项目\meta资产管理`）执行，全部仅使用 Node.js 内置标准库：

| 场景 | 命令（将 `node` 替换为实际 `$NodeExe`） | 退出码与验收判据 |
| --- | --- | --- |
| 仅静态门禁（快速自检） | `node scripts/check.mjs --static-only` | 退出码 `0`：`doc_id` 零硬编码、契约漂移、脱敏泄漏、Chrome QA 注册一致性、任务票 Comments 完整性 5 项扫描 `findings: 0`。 |
| 静态门禁 + 全量单测 | `node scripts/check.mjs --unit-only` | 退出码 `0`：5 项静态扫描全过且 `tests/*.test.mjs` 全部通过（`fail 0` / `skip 0` / `cancelled 0`）。 |
| 全量单元测试（独立运行） | `node --test "tests/*.test.mjs"` | 退出码 `0`：所有测试套件通过，`fail 0` / `skip 0` / `cancelled 0`。 |
| 全量门禁（含 9 组 Chrome QA） | `node scripts/check.mjs`（`BypassSandbox: true`） | 退出码 `0`：静态扫描、全量单测及 `chrome-smoke` / `chrome-queue` / `chrome-lookup` / `chrome-share` / `chrome-accept` / `chrome-assign` / `chrome-bm` / `chrome-page` / `chrome-bm-add-page` 全部通过，且每组 Chrome QA 均输出 `HTTP(S) 请求 0，脚本错误 0`。 |

任一阶段失败时，`scripts/check.mjs` 以非 `0` 退出码结束（参数错误为 `2`，门禁失败为 `1`），并在末尾汇总中明确打印失败项名称、位置与原因。

## 5. 独立冷审 CLI（`dsh.cmd`）调用约定

任务票收口前执行独立冷审使用本机无头 CLI：

```powershell
$p = 'Perform read-only independent cold review for Ticket XX ... Output VERDICT: PASS or VERDICT: BLOCKED.'
& 'D:\工具\deepseek harness\resources\runtime\cli\bin\dsh.cmd' --profile headless $p
```

- **必须单行传参**：Windows PowerShell 经 `cmd.exe` 调用 `dsh.cmd` 时，参数中的换行符会导致 `cmd.exe` 在首个换行处截断提示词；严禁传入多行 here-string，必须构造单行字符串 `$p`。
- **只读冷审分工**：`dsh.cmd` 沙盒内无法拉起 `pwsh`/`cmd` 子进程（会报 `0xC0000142`）；宿主须先运行 `node scripts/check.mjs` 获取实测门禁结果，再交由 `dsh` 做只读代码、契约与文档冷审。
