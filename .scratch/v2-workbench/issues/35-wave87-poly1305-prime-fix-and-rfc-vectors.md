# 35 Wave 8.7 修复密码信封 Poly1305 素数模数缺陷与 RFC 8439 向量校验加固

Status: ready-for-agent
Blocked by: 34

## 背景与上游依据

- 本票源自 Re-Test 1b 纯被动 CDP 监控与本地零网络密码学向量验证报告：[Wave 8.7 Re-Test 1b 密码加密诊断报告](../wave87-retest1b-crypto-diagnosis.md)。
- 规范依据：[编码规范](../../../CODING_STANDARDS.md) · [ADR-0008](../../../docs/adr/0008-local-password-envelope-and-controlled-remember-exception.md)。
- **实机与向量根因定论**：
  1. `extension/transports/password-envelope.mjs:10` 将 Poly1305 素数模数误写为 `MASK_130 = (1n << 130n) - 1n`（$2^{130}-1$），并在 `poly1305Tag`（L345）使用 `% MASK_130` 累乘取模，导致 `crypto_box_seal` 外层 16 字节 Poly1305 认证标签计算错误，Meta 服务端无法解封版本 `5` 密码信封并统一拒绝（`code: 2779004 / api_error_code: 418`）。正确素数为 RFC 8439 / NaCl 规定的 **$2^{130}-5$**（`(1n << 130n) - 5n`）。
  2. 既有单测 `tests/page-transport-and-crypto.test.mjs:213-214` 中的 `decryptPwdBrowserEnvelope` 跳过了 `sealed.subarray(32, 48)`（16 字节 Poly1305 MAC）校验，未能拦截标签错误。

---

## 实施范围

### 1. 修复 `extension/transports/password-envelope.mjs` Poly1305 素数模数

- 将第 10 行 `const MASK_130 = (1n << 130n) - 1n;` 修正为：
  ```js
  const POLY1305_P = (1n << 130n) - 5n;
  ```
- 将 `poly1305Tag`（L345）`acc = ((acc + n) * r) % MASK_130;` 修正为 `acc = ((acc + n) * r) % POLY1305_P;`。
- 导出 `poly1305Tag`（`export function poly1305Tag(key32, message)`）供 RFC 8439 标准向量直测。
- 在 `sealBox(plaintextBytes, recipientPubKeyBytes, cryptoImpl)`（L357）入口补充防越界守卫：
  ```js
  if (plaintextBytes.length > 32) {
    throw new RangeError('sealBox payload exceeds 32 bytes');
  }
  ```

### 2. 加固 `tests/page-transport-and-crypto.test.mjs` 密码学测试向量与完整 MAC 校验

- 升级 `decryptPwdBrowserEnvelope`（L197–236）：
  1. 新增独立参考实现 `poly1305Ref(key32, message)`（使用标准素数 `(1n << 130n) - 5n`）；
  2. 读取 `const actualTag = sealed.subarray(32, 48);`，用 `ks.subarray(0, 32)` 对 `boxCiphertext` 计算 `expectedTag`，通过 `crypto.timingSafeEqual(expectedTag, actualTag)` 严格校验 Poly1305 标签（不得跳过）；
  3. 继续保留 X25519 + BLAKE2b + HSalsa20/Salsa20 + AES-256-GCM 完整解封。
- 新增独立测试用例覆盖：
  1. **RFC 8439 Section 2.5.2 Poly1305 标准测试向量**：
     - key：`85d6be7857556d337f4452fe42d506a80103808afb0db2fd4abff6af4149f51b`
     - message：`"Cryptographic Forum Research Group"`（ASCII）
     - expected tag：`a8061dc1305136c6c22b8baf0c0127a9`
     - 校验 `poly1305Tag` 与独立 `poly1305Ref` 均 100% 精确匹配。
  2. **信封完整性篡改拒绝测试**：对 `encryptPasswordEnvelope` 生成的 `#PWD_BROWSER:5:` 信封翻转 `sealed`（tag 或 ciphertext）任意 1 bit，校验 `decryptPwdBrowserEnvelope` 必定失败抛出错误。

---

## 兼容性与安全红线

- **仅允许修改**：`extension/transports/password-envelope.mjs`、`tests/page-transport-and-crypto.test.mjs` 与本票 `## Comments`。
- **严禁修改**：其余所有 `extension/**`、`tests/**`、`qa/**`、`scripts/**`、`docs/**` 文件。
- **验收门禁**：
  1. 轻量单测：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs --unit-only`
  2. 全量门禁（需 `BypassSandbox: true`）：`& "D:\工具\deepseek harness\resources\runtime\primary-runtime\dependencies\node\bin\node.exe" scripts/check.mjs`
  - 退出码必须为 `0`（5 类静态门禁 `findings: 0`，全量单元测试 `fail 0` / `skip 0` / `cancelled 0`，9/9 Chrome 隔离 QA 全绿）。
- 交付时将变更清单与实测摘要追加至本票末尾 `## Comments` 章节下（禁止重复 `## Comments` 标题），并以 **Markdown** 输出交付报告。

## Comments

### 交付记录（Wave 8.7 修复密码信封 Poly1305 素数模数缺陷与 RFC 8439 向量校验加固）

- **变更文件清单**：
  - `extension/transports/password-envelope.mjs`：
    1. 将 `MASK_130 = (1n << 130n) - 1n` 修正为 `POLY1305_P = (1n << 130n) - 5n`（RFC 8439 / NaCl 标准素数 $2^{130}-5$）；
    2. 将 `poly1305Tag` 中的 `% MASK_130` 修正为 `% POLY1305_P`，并导出 `poly1305Tag`；
    3. 在 `sealBox` 入口补充 `if (plaintextBytes.length > 32) throw new RangeError('sealBox payload exceeds 32 bytes');` 防越界守卫。
  - `tests/page-transport-and-crypto.test.mjs`：
    1. 升级 `decryptPwdBrowserEnvelope`：新增独立参考实现 `poly1305Ref`（素数 `(1n << 130n) - 5n`），使用 `crypto.timingSafeEqual` 严格校验 `sealed.subarray(32, 48)` 16 字节 Poly1305 标签；
    2. 新增独立测试覆盖 RFC 8439 Section 2.5.2 Poly1305 标准测试向量（`a8061dc1305136c6c22b8baf0c0127a9`），以及翻转 `sealed` tag/ciphertext 任意 1 bit 必定抛出 `Poly1305 MAC` 校验失败。
- **门禁实测摘要**：
  - 轻量门禁 `node scripts/check.mjs --unit-only`：退出码 `0`，5 类静态门禁 `findings: 0`，全量单元测试 `477/477` 通过（`fail 0` / `skip 0` / `cancelled 0`）。
  - 全量门禁 `node scripts/check.mjs`（`BypassSandbox: true`）：退出码 `0`（总耗时 `73985 ms`，失败项 `0`），5 类静态门禁 `findings: 0`，全量单元测试通过，`9/9` Chrome 隔离 QA 全部 `PASS` 且输出 `HTTP(S) 请求 0，脚本错误 0`。

### 复核与终验记录（2026-12-03）

- **代码与测试核验结论**：
  - `extension/transports/password-envelope.mjs`：已确认第 10 行 `POLY1305_P = (1n << 130n) - 5n`、第 328 行 `export function poly1305Tag(key32, message)`、第 345 行 `% POLY1305_P` 取模以及第 358–360 行 `sealBox` 入口 `if (plaintextBytes.length > 32) throw new RangeError('sealBox payload exceeds 32 bytes');` 均已准确就位。
  - `tests/page-transport-and-crypto.test.mjs`：已确认 `poly1305Ref`（素数 `(1n << 130n) - 5n`）、`decryptPwdBrowserEnvelope` 中 `crypto.timingSafeEqual(expectedTag, actualTag)` 严格标签校验，以及 RFC 8439 Section 2.5.2 向量与 1-bit 篡改拒绝测试均已就位。
- **门禁复核实测数据**：
  - 轻量门禁 `node scripts/check.mjs --unit-only`：退出码 `0`（总耗时 `4232 ms`，失败项 `0`），5 类静态门禁 `findings: 0`，全量单元测试 `477/477` 通过（`fail 0 / skip 0 / cancelled 0`）。
  - 全量门禁 `node scripts/check.mjs`（`BypassSandbox: true`）：退出码 `0`（总耗时 `87913 ms`，失败项 `0`），5 类静态门禁 `findings: 0`（`298 ms`），全量单元测试 `PASS`（`2039 ms`），`9/9` Chrome 隔离 QA（`chrome-smoke`、`chrome-queue`、`chrome-lookup`、`chrome-share`、`chrome-accept`、`chrome-assign`、`chrome-bm`、`chrome-page`、`chrome-bm-add-page`）全部 `PASS` 且均输出 `HTTP(S) 请求 0，脚本错误 0`。
