# 01 统一回归与静态门禁脚本及本机环境文档

Status: ready-for-agent

## 背景与目标

V1 阶段复盘指出，仓库目前缺少一键执行单元测试、6 组 Chrome 无外网 QA 以及静态防回归检查的统一入口；同时 Windows 本机 `node.exe` 路径与 Chrome QA 需 `BypassSandbox: true` 的执行约束也未沉淀为文档。本任务交付 `scripts/check.mjs` 门禁脚本、`docs/agents/local-env.md` 本机环境说明及静态扫描单元测试，作为后续 V2 所有 Wave 的统一验收入口。

## 具体交付物

1. **统一门禁脚本 `scripts/check.mjs`**（仅使用 Node.js 内置标准库，兼容当前本机 Node 24）：
   - 支持模式参数：
     - 默认（无参数）：依次执行「静态门禁扫描」→「全量单元测试 `node --test "tests/*.test.mjs"`」→「6 组 Chrome 隔离 QA（`qa/chrome-smoke.mjs`、`qa/chrome-queue.mjs`、`qa/chrome-lookup.mjs`、`qa/chrome-share.mjs`、`qa/chrome-accept.mjs`、`qa/chrome-assign.mjs`）」；
     - `--static-only`：仅执行 3 类静态扫描；
     - `--unit-only`：仅执行静态扫描 + `node --test "tests/*.test.mjs"`（便于无浏览器环境或沙盒内快速回归）。
   - 导出可测试的纯静态扫描函数（供单元测试直接对临时夹具目录验证正反例），并在主入口汇总各项退出码与耗时，任一失败即以非 0 退出码结束并打印明确失败项。
   - **3 类静态门禁扫描**：
     1. **`doc_id` 零硬编码扫描**：扫描 `extension/**/*.mjs`，禁止在传输或业务源码中出现 GraphQL `doc_id` / `docId` 硬编码数字常量（`extension/config/*.json` 与 `extension/contract-adapter.mjs` 中的退役黑名单 `RETIRED_DOC_IDS` 除外）。
     2. **契约漂移扫描**：校验 `extension/config/session-contracts.json` 声明的 `reads` 与 `writes` 操作名与 `extension/contract-adapter.mjs` 允许集合一致，且不包含 `RETIRED_DOC_IDS` 中的退役 `doc_id`（如 `24040566188906095`）。
     3. **脱敏泄漏扫描**：扫描 `extension/`、`docs/`、`scripts/` 与 `.scratch/` 中的文本文件（允许显式标注的脱敏占位符如 `@token@`、`{bm_id}`、`61550000...` 测试夹具），检测并拦阻真实凭证与敏感头特征（如 `c_user=\d+`、`xs=[^;\s]+`、`EAA[A-Za-z0-9]{40,}`、`#PWD_BROWSER:\d+:\d+:`、`Authorization:\s*Bearer\s+[A-Za-z0-9._-]{20,}` 等）。
2. **本机环境文档 `docs/agents/local-env.md`**：
   - 记录本机 `node.exe` 查找方式与常规路径约定（以及 `CHROME_PATH` 环境变量覆盖说明）；
   - 明确记录在 Windows 沙盒环境下运行 6 组 Chrome QA 或 `node scripts/check.mjs` 全量模式时，必须使用 `BypassSandbox: true`（因隔离 Chrome 启动临时配置与本地 DevTools 端口连接需要沙盒外执行），而 `--static-only` 与 `--unit-only` 应在标准沙盒内优先运行；
   - 列出标准日常校验命令与退出码判据。
3. **静态门禁单元测试 `tests/check-gate.test.mjs`**：
   - 使用临时目录夹具覆盖 3 类静态扫描：正常通过、`extension/*.mjs` 硬编码 `doc_id` 拦阻、`session-contracts.json` 与 `contract-adapter.mjs` 操作名漂移或使用退役 `doc_id` 拦阻、以及含真实 Cookie/Token/`#PWD_BROWSER:` 特征文本拦阻。

## 工程边界与约束

- 严禁修改现有 `extension/` 业务代码与 `qa/*.mjs` 逻辑（仅读取 `extension/` 与 `qa/`）；
- 不引入任何第三方 npm 依赖，只使用 Node.js 标准库；
- 扫描规则不得对 V1 既有脱敏测试夹具产生误报。

## 验收条件

1. 运行 `node --test "tests/*.test.mjs"`：退出码 `0`，包含新增的 `tests/check-gate.test.mjs`，全部通过（fail/skip/cancelled 均为 0）。
2. 运行 `node scripts/check.mjs --unit-only`：退出码 `0`，输出静态扫描通过与全量单测通过摘要。
3. 在 `BypassSandbox: true` 下运行 `node scripts/check.mjs`：退出码 `0`，静态扫描、全量单测与 6 组 Chrome QA 全部通过，且观测到的外部 HTTP(S) 请求与脚本错误均为 0。
4. `docs/agents/local-env.md` 内容清晰覆盖 `node.exe` 路径说明、`CHROME_PATH` 与 `BypassSandbox: true` 规则。

## Comments

### 2026-12-01 实施与门禁实测记录

- **交付物**：
  - `scripts/check.mjs`（仅用 Node.js 标准库，支持默认全量、`--static-only`、`--unit-only` 与 `--help`，导出 `CHROME_QA_SCRIPTS`、`parseArgs`、`scanHardcodedDocIds`、`scanContractDrift`、`scanSecretLeaks`、`runStaticChecks`）
  - `docs/agents/local-env.md`（记录本机 `node.exe` 查找与 `D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe` 路径、`CHROME_PATH` 覆盖、Windows 沙盒与 `BypassSandbox: true` 边界及日常校验命令判据）
  - `tests/check-gate.test.mjs`（6 项单测覆盖实仓自检、CLI 参数解析、干净夹具与三类静态扫描拦截反例）
- **实测环境**：Node.js `v24.21.0`、Chrome `157.0.8103.80`（未修改任何 `extension/` 或 `qa/` 文件）。
- **验证命令与实测输出**：
  1. `node --test "tests/*.test.mjs"`（标准沙盒，`BypassSandbox: false`）：退出码 `0`；`tests 340 | pass 340 | fail 0 | cancelled 0 | skipped 0 | duration_ms 890.9243`（含 `tests/check-gate.test.mjs` 6/6 通过）。
  2. `node scripts/check.mjs --static-only`（标准沙盒，`BypassSandbox: false`）：退出码 `0`；`doc_id` 零硬编码扫描（findings: 0）、契约漂移扫描（findings: 0）、脱敏泄漏扫描（findings: 0）全部 `PASS`，总耗时 `75 ms`。
  3. `node scripts/check.mjs --unit-only`（标准沙盒，`BypassSandbox: false`）：退出码 `0`；静态门禁扫描 `PASS`（90 ms）+ 全量单元测试 `PASS`（340/340，1161 ms），总耗时 `1252 ms`，失败项 `0`。
  4. `node scripts/check.mjs`（全量模式，`BypassSandbox: true`）：退出码 `0`；静态门禁扫描 `PASS`（65 ms）+ 全量单元测试 `PASS`（340/340，849 ms）+ 6 组 Chrome 隔离 QA 全部 `PASS`（`qa/chrome-smoke.mjs` 1650 ms、`qa/chrome-queue.mjs` 1669 ms、`qa/chrome-lookup.mjs` 1071 ms、`qa/chrome-share.mjs` 6089 ms、`qa/chrome-accept.mjs` 1386 ms、`qa/chrome-assign.mjs` 14960 ms），各组 Chrome QA 均观测到“工作台与扩展后台发起的 HTTP(S) 请求 0，脚本错误 0”，总耗时 `27744 ms`，失败项 `0`。
