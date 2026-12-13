import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

export const CHROME_QA_SCRIPTS = [
  'qa/chrome-smoke.mjs',
  'qa/chrome-queue.mjs',
  'qa/chrome-lookup.mjs',
  'qa/chrome-share.mjs',
  'qa/chrome-accept.mjs',
  'qa/chrome-assign.mjs',
  'qa/chrome-bm.mjs',
  'qa/chrome-page.mjs',
  'qa/chrome-bm-add-page.mjs'
];

export const CHROME_QA_HELPER_FILES = new Set(['qa/chrome-driver.mjs']);

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.eot',
  '.pdf', '.zip', '.gz', '.7z', '.exe', '.dll', '.bin'
]);

const SECRET_SCAN_ROOTS = ['extension', 'docs', 'scripts', '.scratch'];

export function parseArgs(argv) {
  let mode = 'full';
  let help = false;
  let modeSet = false;

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--static-only' || arg === '--unit-only') {
      const requested = arg === '--static-only' ? 'static-only' : 'unit-only';
      if (modeSet && mode !== requested) {
        return { error: `冲突的模式参数：${arg}` };
      }
      mode = requested;
      modeSet = true;
      continue;
    }
    return { error: `未知参数：${arg}` };
  }

  return { mode, help };
}

function toPosixRelative(rootDir, fullPath) {
  return path.relative(rootDir, fullPath).split(path.sep).join('/');
}

async function walkFiles(dir, predicate = () => true, out = []) {
  if (!existsSync(dir)) return out;
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkFiles(fullPath, predicate, out);
    } else if (entry.isFile() && predicate(fullPath, entry.name)) {
      out.push(fullPath);
    }
  }
  return out;
}

function extractJsStringSet(source, identifier) {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`const\\s+${escaped}\\s*=\\s*new\\s+Set\\s*\\(\\s*\\[([\\s\\S]*?)\\]\\s*\\)`).exec(source);
  if (!match) return null;
  const values = new Set();
  for (const strMatch of match[1].matchAll(/['"]([^'"]+)['"]/g)) {
    values.add(strMatch[1]);
  }
  return values;
}

function collectContractDocIds(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectContractDocIds(item, out);
    return out;
  }
  for (const [key, value] of Object.entries(node)) {
    if ((key === 'docId' || key === 'doc_id') && (typeof value === 'string' || typeof value === 'number')) {
      out.push({ key, value: String(value) });
    } else if (value && typeof value === 'object') {
      collectContractDocIds(value, out);
    }
  }
  return out;
}

function maskRetiredDocIdsBlock(source) {
  return source.replace(
    /const\s+RETIRED_DOC_IDS\s*=\s*new\s+Set\s*\(\s*\[[\s\S]*?\]\s*\)\s*;?/g,
    block => block.replace(/[^\r\n]/g, ' ')
  );
}

export async function scanHardcodedDocIds(rootDir) {
  const findings = [];
  const extensionDir = path.join(rootDir, 'extension');
  const contractsPath = path.join(extensionDir, 'config', 'session-contracts.json');
  const knownContractDocIds = new Set();

  if (existsSync(contractsPath)) {
    try {
      const parsed = JSON.parse(await readFile(contractsPath, 'utf8'));
      for (const { value } of collectContractDocIds(parsed)) {
        if (/^\d{6,}$/.test(value)) knownContractDocIds.add(value);
      }
    } catch {
      // Malformed JSON is reported by scanContractDrift.
    }
  }

  const mjsFiles = await walkFiles(extensionDir, (_full, name) => name.endsWith('.mjs'));
  const docIdAssignRegex = /(?:['"`]?[a-zA-Z0-9_]*doc_?id['"`]?\s*[:=]\s*['"`]?(\d{6,})['"`]?|\b[A-Z0-9_]*DOC_IDS?\b\s*=\s*(?:new\s+Set\s*\(\s*)?\[[^\]]*?['"`](\d{6,})['"`]|\.(?:set|append)\(\s*['"`]doc_?id['"`]\s*,\s*['"`]?(\d{6,})['"`]?|\bdoc_?id=(\d{6,})\b)/gi;

  for (const filePath of mjsFiles) {
    const relPath = toPosixRelative(rootDir, filePath);
    let content = await readFile(filePath, 'utf8');
    if (relPath === 'extension/contract-adapter.mjs') {
      content = maskRetiredDocIdsBlock(content);
    }

    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      let flaggedOnLine = false;

      docIdAssignRegex.lastIndex = 0;
      let match;
      while ((match = docIdAssignRegex.exec(line)) !== null) {
        const numericId = match[1] || match[2] || match[3] || match[4];
        findings.push({
          file: relPath,
          line: index + 1,
          rule: 'doc-id-hardcoded',
          detail: `禁止在扩展源码中硬编码 doc_id/docId 数字常量 (${numericId})`
        });
        flaggedOnLine = true;
      }

      if (!flaggedOnLine && knownContractDocIds.size > 0) {
        for (const knownId of knownContractDocIds) {
          if (new RegExp(`\\b${knownId}\\b`).test(line)) {
            findings.push({
              file: relPath,
              line: index + 1,
              rule: 'doc-id-hardcoded',
              detail: `禁止在扩展源码中硬编码契约 docId (${knownId})`
            });
            break;
          }
        }
      }
    }
  }

  return { ok: findings.length === 0, findings };
}

export async function scanContractDrift(rootDir) {
  const findings = [];
  const contractsRel = 'extension/config/session-contracts.json';
  const adapterRel = 'extension/contract-adapter.mjs';
  const contractsPath = path.join(rootDir, contractsRel);
  const adapterPath = path.join(rootDir, adapterRel);

  let contracts;
  try {
    contracts = JSON.parse(await readFile(contractsPath, 'utf8'));
  } catch (error) {
    findings.push({
      file: contractsRel,
      line: 1,
      rule: 'contract-json-invalid',
      detail: `无法读取或解析 ${contractsRel}：${error.message}`
    });
    return { ok: false, findings };
  }

  let adapterSource;
  try {
    adapterSource = await readFile(adapterPath, 'utf8');
  } catch (error) {
    findings.push({
      file: adapterRel,
      line: 1,
      rule: 'contract-adapter-missing',
      detail: `无法读取 ${adapterRel}：${error.message}`
    });
    return { ok: false, findings };
  }

  const sessionOperations = extractJsStringSet(adapterSource, 'sessionOperations');
  if (!sessionOperations) {
    findings.push({
      file: adapterRel,
      line: 1,
      rule: 'contract-adapter-parse',
      detail: '无法从 contract-adapter.mjs 解析 sessionOperations 集合'
    });
  }

  const retiredDocIds = extractJsStringSet(adapterSource, 'RETIRED_DOC_IDS');
  if (!retiredDocIds) {
    findings.push({
      file: adapterRel,
      line: 1,
      rule: 'contract-adapter-parse',
      detail: '无法从 contract-adapter.mjs 解析 RETIRED_DOC_IDS 集合'
    });
  }

  if (!contracts || typeof contracts !== 'object' || Array.isArray(contracts) ||
      !contracts.reads || typeof contracts.reads !== 'object' || Array.isArray(contracts.reads) ||
      !contracts.writes || typeof contracts.writes !== 'object' || Array.isArray(contracts.writes)) {
    findings.push({
      file: contractsRel,
      line: 1,
      rule: 'contract-shape-invalid',
      detail: 'session-contracts.json 必须包含 reads 与 writes 对象'
    });
    return { ok: false, findings };
  }

  const readOps = Object.keys(contracts.reads);
  const writeOps = Object.keys(contracts.writes);
  const configOps = new Set([...readOps, ...writeOps]);

  for (const op of readOps) {
    if (Object.hasOwn(contracts.writes, op)) {
      findings.push({
        file: contractsRel,
        line: 1,
        rule: 'contract-duplicate-operation',
        detail: `操作 ${op} 同时出现在 reads 与 writes 中`
      });
    }
  }

  for (const [section, expectedMethod] of [['reads', 'GET'], ['writes', 'POST']]) {
    for (const [op, def] of Object.entries(contracts[section])) {
      if (!def || typeof def !== 'object') {
        findings.push({
          file: contractsRel,
          line: 1,
          rule: 'contract-entry-invalid',
          detail: `${section}.${op} 必须为对象`
        });
        continue;
      }
      if (def.operation !== op) {
        findings.push({
          file: contractsRel,
          line: 1,
          rule: 'contract-operation-mismatch',
          detail: `${section}.${op} 的 operation 字段 (${String(def.operation)}) 与键名不一致`
        });
      }
      if (def.method !== expectedMethod) {
        findings.push({
          file: contractsRel,
          line: 1,
          rule: 'contract-method-mismatch',
          detail: `${section}.${op} 的 method 必须为 ${expectedMethod}，实际为 ${String(def.method)}`
        });
      }
      if (def.channel !== 'browser-session') {
        findings.push({
          file: contractsRel,
          line: 1,
          rule: 'contract-channel-mismatch',
          detail: `${section}.${op} 的 channel 必须为 browser-session，实际为 ${String(def.channel)}`
        });
      }
    }
  }

  if (sessionOperations) {
    for (const op of configOps) {
      if (!sessionOperations.has(op)) {
        findings.push({
          file: contractsRel,
          line: 1,
          rule: 'contract-drift-missing-in-adapter',
          detail: `session-contracts.json 声明的操作 ${op} 未在 contract-adapter.mjs 的 sessionOperations 中允许`
        });
      }
    }
    for (const op of sessionOperations) {
      if (!configOps.has(op)) {
        findings.push({
          file: adapterRel,
          line: 1,
          rule: 'contract-drift-missing-in-config',
          detail: `contract-adapter.mjs 允许的操作 ${op} 未在 session-contracts.json 中声明`
        });
      }
    }
  }

  for (const { key, value } of collectContractDocIds(contracts)) {
    if (!/^\d+$/.test(value)) {
      findings.push({
        file: contractsRel,
        line: 1,
        rule: 'contract-invalid-doc-id',
        detail: `session-contracts.json 中存在非纯数字 ${key} (${value})`
      });
    } else if (retiredDocIds && retiredDocIds.has(value)) {
      findings.push({
        file: contractsRel,
        line: 1,
        rule: 'contract-retired-doc-id',
        detail: `session-contracts.json 使用了已退役黑名单 doc_id (${value})`
      });
    }
  }

  const archDocRel = 'docs/HANDOFF-V2-ARCHITECTURE.md';
  const archDocPath = path.join(rootDir, archDocRel);
  if (existsSync(archDocPath)) {
    const bmSessionOperations = extractJsStringSet(adapterSource, 'BM_SESSION_OPERATIONS');
    const docLines = (await readFile(archDocPath, 'utf8')).split(/\r?\n/);
    const checks = [
      { regex: /(\d+)\s*项读操作/g, expected: readOps.length, label: '读操作' },
      { regex: /(\d+)\s*项写操作/g, expected: writeOps.length, label: '写操作' }
    ];
    if (bmSessionOperations) {
      checks.push({
        regex: /(\d+)\s*项\s*`?BM_SESSION_OPERATIONS`?/g,
        expected: bmSessionOperations.size,
        label: 'BM_SESSION_OPERATIONS'
      });
    }
    for (let index = 0; index < docLines.length; index++) {
      const line = docLines[index];
      for (const { regex, expected, label } of checks) {
        regex.lastIndex = 0;
        let match;
        while ((match = regex.exec(line)) !== null) {
          const documented = Number(match[1]);
          if (documented !== expected) {
            findings.push({
              file: archDocRel,
              line: index + 1,
              rule: 'contract-doc-count-drift',
              detail: `${archDocRel} 记载了 ${documented} 项${label}，但代码实际为 ${expected} 项`
            });
          }
        }
      }
    }
  }

  return { ok: findings.length === 0, findings };
}

function isAllowedPlaceholder(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return true;
  if (/^@[^@]+@$/.test(trimmed)) return true;
  if (/^\{[^}]+\}$/.test(trimmed)) return true;
  if (/^<[^>]+>$/.test(trimmed)) return true;
  if (/^\[[^\]]+\]$/.test(trimmed)) return true;
  if (/^(?:redacted|placeholder|example|dummy|sample|none|null|undefined)$/i.test(trimmed)) return true;
  if (/^[x*]{4,}$/i.test(trimmed)) return true;
  if (/^61550000\d*$/.test(trimmed)) return true;
  return false;
}

function redactSecret(value, prefixLen = 4) {
  const str = String(value);
  if (str.length <= prefixLen) return '[REDACTED]';
  return `${str.slice(0, prefixLen)}...[REDACTED]`;
}

export async function scanSecretLeaks(rootDir) {
  const findings = [];
  const rules = [
    {
      name: 'secret-cookie-c-user',
      regex: /\bc_user\s*=\s*(\d+)\b/gi,
      check: match => !isAllowedPlaceholder(match[1]),
      describe: match => `检测到疑似真实 c_user Cookie (${redactSecret(match[0], 11)})`
    },
    {
      name: 'secret-cookie-xs',
      regex: /\bxs=([A-Za-z0-9%_.:-]{6,})/g,
      check: match => !isAllowedPlaceholder(match[1]),
      describe: match => `检测到疑似真实 xs Cookie (${redactSecret(match[0], 6)})`
    },
    {
      name: 'secret-meta-access-token',
      regex: /\bEAA[A-Za-z0-9_-]{40,}\b/g,
      check: match => !isAllowedPlaceholder(match[0]),
      describe: match => `检测到疑似真实 Meta Access Token (${redactSecret(match[0], 6)})`
    },
    {
      name: 'secret-pwd-browser-envelope',
      regex: /#PWD_BROWSER:\d+:\d+:/g,
      check: () => true,
      describe: match => `检测到 #PWD_BROWSER 密码信封特征 (${match[0]}[REDACTED])`
    },
    {
      name: 'secret-auth-bearer-header',
      regex: /Authorization\s*:\s*Bearer\s+([A-Za-z0-9._-]{20,})/gi,
      check: match => !isAllowedPlaceholder(match[1]),
      describe: match => `检测到疑似真实 Authorization Bearer 凭证 (Bearer ${redactSecret(match[1], 4)})`
    },
    {
      name: 'secret-two-step-encrypted-context',
      regex: /(?:\\?["'])?(?:encrypted_context|encryptedContext)(?:\\?["'])?\s*[:=]\s*\\?["']([A-Za-z0-9+/=_-]{40,})\\?["']/g,
      check: match => !isAllowedPlaceholder(match[1]),
      describe: match => `检测到疑似真实 2FA encrypted_context 载荷 (${redactSecret(match[1], 6)})`
    },
    {
      name: 'secret-two-step-shared-prefs',
      regex: /(?:\\?["'])?shared_prefs_data(?:\\?["'])?\s*[:=]\s*\\?["']([A-Za-z0-9+/=_-]{40,})\\?["']/g,
      check: match => !isAllowedPlaceholder(match[1]),
      describe: match => `检测到疑似真实 2FA shared_prefs_data 载荷 (${redactSecret(match[1], 6)})`
    }
  ];

  for (const rootName of SECRET_SCAN_ROOTS) {
    const scanDir = path.join(rootDir, rootName);
    const files = await walkFiles(scanDir, (_full, name) => {
      const ext = path.extname(name).toLowerCase();
      return !BINARY_EXTENSIONS.has(ext);
    });

    for (const filePath of files) {
      const rawBuffer = await readFile(filePath);
      if (rawBuffer.includes(0)) continue;

      const relPath = toPosixRelative(rootDir, filePath);
      const lines = rawBuffer.toString('utf8').split(/\r?\n/);

      for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        for (const rule of rules) {
          rule.regex.lastIndex = 0;
          let match;
          while ((match = rule.regex.exec(line)) !== null) {
            if (!rule.check(match)) continue;
            findings.push({
              file: relPath,
              line: index + 1,
              rule: rule.name,
              detail: rule.describe(match)
            });
          }
        }
      }
    }
  }

  return { ok: findings.length === 0, findings };
}

export async function scanChromeQaDrift(rootDir, registeredScripts = CHROME_QA_SCRIPTS) {
  const findings = [];
  const registeredSet = new Set();

  for (const scriptRel of registeredScripts) {
    if (registeredSet.has(scriptRel)) {
      findings.push({
        file: 'scripts/check.mjs',
        line: 1,
        rule: 'qa-registry-duplicate',
        detail: `CHROME_QA_SCRIPTS 中存在重复登记的脚本：${scriptRel}`
      });
      continue;
    }
    registeredSet.add(scriptRel);
  }

  const qaDir = path.join(rootDir, 'qa');
  const actualScripts = new Set();
  if (existsSync(qaDir)) {
    const entries = await readdir(qaDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isFile() || !/^chrome-.*\.mjs$/.test(entry.name)) continue;
      const relPath = `qa/${entry.name}`;
      if (CHROME_QA_HELPER_FILES.has(relPath)) continue;
      actualScripts.add(relPath);
    }
  }

  for (const scriptRel of registeredSet) {
    if (!actualScripts.has(scriptRel)) {
      findings.push({
        file: 'scripts/check.mjs',
        line: 1,
        rule: 'qa-registry-missing-file',
        detail: `CHROME_QA_SCRIPTS 登记的 QA 脚本不存在或不在 qa/chrome-*.mjs 中：${scriptRel}`
      });
    }
  }

  for (const scriptRel of [...actualScripts].sort()) {
    if (!registeredSet.has(scriptRel)) {
      findings.push({
        file: scriptRel,
        line: 1,
        rule: 'qa-registry-unregistered-script',
        detail: `发现未登记到 scripts/check.mjs CHROME_QA_SCRIPTS 的 Chrome QA 脚本：${scriptRel}`
      });
    }
  }

  return { ok: findings.length === 0, findings };
}

export async function scanIssueCommentsIntegrity(rootDir) {
  const findings = [];
  const issuesDir = path.join(rootDir, '.scratch', 'v2-workbench', 'issues');
  if (!existsSync(issuesDir)) {
    return { ok: true, findings };
  }

  const entries = await readdir(issuesDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const fullPath = path.join(issuesDir, entry.name);
    const relPath = toPosixRelative(rootDir, fullPath);
    const content = await readFile(fullPath, 'utf8');
    const lines = content.split(/\r?\n/);

    let fenceChar = null;
    let fenceLength = 0;
    const commentLines = [];

    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!fenceChar) {
          fenceChar = marker[0];
          fenceLength = marker.length;
        } else if (marker[0] === fenceChar && marker.length >= fenceLength) {
          fenceChar = null;
          fenceLength = 0;
        }
        continue;
      }

      if (!fenceChar && /^##\s+Comments\s*$/i.test(line)) {
        commentLines.push(index + 1);
      }
    }

    if (commentLines.length > 1) {
      findings.push({
        file: relPath,
        line: commentLines[1],
        rule: 'issue-duplicate-comments-heading',
        detail: `任务票存在重复的 "## Comments" 章节（出现 ${commentLines.length} 次，行号：${commentLines.join(', ')}）`
      });
    }
  }

  return { ok: findings.length === 0, findings };
}

export async function runStaticChecks(rootDir) {
  const runTimed = async fn => {
    const start = performance.now();
    const result = await fn(rootDir);
    return { ...result, durationMs: Math.round(performance.now() - start) };
  };

  const docIdHardcoding = await runTimed(scanHardcodedDocIds);
  const contractDrift = await runTimed(scanContractDrift);
  const secretLeaks = await runTimed(scanSecretLeaks);
  const chromeQaDrift = await runTimed(scanChromeQaDrift);
  const issueComments = await runTimed(scanIssueCommentsIntegrity);

  const findings = [
    ...docIdHardcoding.findings,
    ...contractDrift.findings,
    ...secretLeaks.findings,
    ...chromeQaDrift.findings,
    ...issueComments.findings
  ];

  return {
    ok:
      docIdHardcoding.ok &&
      contractDrift.ok &&
      secretLeaks.ok &&
      chromeQaDrift.ok &&
      issueComments.ok,
    results: { docIdHardcoding, contractDrift, secretLeaks, chromeQaDrift, issueComments },
    findings
  };
}

function runNodeCommand(args, cwd, { captureStdout = false } = {}) {
  return new Promise(resolve => {
    const start = performance.now();
    const child = spawn(process.execPath, args, {
      cwd,
      stdio: ['ignore', captureStdout ? 'pipe' : 'inherit', 'inherit'],
      windowsHide: true
    });

    let stdout = '';
    if (captureStdout && child.stdout) {
      child.stdout.on('data', chunk => {
        const text = chunk.toString('utf8');
        stdout += text;
        process.stdout.write(text);
      });
    }

    child.on('error', error => {
      resolve({
        code: 1,
        durationMs: Math.round(performance.now() - start),
        stdout,
        error: error.message
      });
    });

    child.on('close', (code, signal) => {
      resolve({
        code: code ?? (signal ? 1 : 0),
        durationMs: Math.round(performance.now() - start),
        stdout,
        error: signal ? `进程被信号终止：${signal}` : null
      });
    });
  });
}

async function listUnitTestFiles(rootDir) {
  const testsDir = path.join(rootDir, 'tests');
  if (!existsSync(testsDir)) return [];
  const entries = await readdir(testsDir, { withFileTypes: true });
  return entries
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map(entry => path.join('tests', entry.name))
    .sort();
}

function printStaticStage(label, result) {
  const status = result.ok ? 'PASS' : 'FAIL';
  console.log(`[${status}] ${label} (${result.durationMs} ms, findings: ${result.findings.length})`);
  for (const finding of result.findings) {
    console.error(`  - ${finding.file}:${finding.line} [${finding.rule}] ${finding.detail}`);
  }
}

function printUsage() {
  console.log([
    '用法：node scripts/check.mjs [--static-only | --unit-only | --help]',
    `  (无参数)        静态门禁扫描 -> 全量单元测试 -> ${CHROME_QA_SCRIPTS.length} 组 Chrome 隔离 QA`,
    '  --static-only   仅执行 5 类静态门禁扫描',
    '  --unit-only     执行静态门禁扫描 + 全量单元测试'
  ].join('\n'));
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(parsed.error);
    printUsage();
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    printUsage();
    return;
  }

  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const summary = [];
  const totalStart = performance.now();

  console.log(`=== 1. 静态门禁扫描 (mode=${parsed.mode}) ===`);
  const staticOutcome = await runStaticChecks(repoRoot);
  printStaticStage('doc_id 零硬编码扫描', staticOutcome.results.docIdHardcoding);
  printStaticStage('契约漂移扫描', staticOutcome.results.contractDrift);
  printStaticStage('脱敏泄漏扫描', staticOutcome.results.secretLeaks);
  printStaticStage('Chrome QA 注册一致性扫描', staticOutcome.results.chromeQaDrift);
  printStaticStage('任务票 Comments 完整性扫描', staticOutcome.results.issueComments);
  summary.push({
    name: '静态门禁扫描',
    ok: staticOutcome.ok,
    code: staticOutcome.ok ? 0 : 1,
    durationMs:
      staticOutcome.results.docIdHardcoding.durationMs +
      staticOutcome.results.contractDrift.durationMs +
      staticOutcome.results.secretLeaks.durationMs +
      staticOutcome.results.chromeQaDrift.durationMs +
      staticOutcome.results.issueComments.durationMs
  });

  if (parsed.mode === 'unit-only' || parsed.mode === 'full') {
    console.log('\n=== 2. 全量单元测试 (node --test "tests/*.test.mjs") ===');
    const testFiles = await listUnitTestFiles(repoRoot);
    if (testFiles.length === 0) {
      console.error('[FAIL] 未找到 tests/*.test.mjs 测试文件');
      summary.push({ name: '全量单元测试', ok: false, code: 1, durationMs: 0 });
    } else {
      const unitResult = await runNodeCommand(['--test', ...testFiles], repoRoot);
      const unitOk = unitResult.code === 0;
      summary.push({ name: '全量单元测试', ok: unitOk, code: unitResult.code, durationMs: unitResult.durationMs });
      if (!unitOk && unitResult.error) {
        console.error(`  - 单元测试异常：${unitResult.error}`);
      }
    }
  }

  if (parsed.mode === 'full') {
    console.log(`\n=== 3. ${CHROME_QA_SCRIPTS.length} 组 Chrome 隔离 QA ===`);
    for (const scriptPath of CHROME_QA_SCRIPTS) {
      console.log(`\n--- 运行 ${scriptPath} ---`);
      const qaResult = await runNodeCommand([scriptPath], repoRoot, { captureStdout: true });
      const zeroTelemetryOk = qaResult.stdout.includes('HTTP(S) 请求 0') && qaResult.stdout.includes('脚本错误 0');
      const qaOk = qaResult.code === 0 && zeroTelemetryOk;
      if (qaResult.code === 0 && !zeroTelemetryOk) {
        console.error(`[FAIL] ${scriptPath} 未观测到“HTTP(S) 请求 0，脚本错误 0”验收输出`);
      } else if (!qaOk && qaResult.error) {
        console.error(`[FAIL] ${scriptPath} 执行异常：${qaResult.error}`);
      }
      summary.push({
        name: scriptPath,
        ok: qaOk,
        code: qaOk ? 0 : (qaResult.code || 1),
        durationMs: qaResult.durationMs
      });
    }
  }

  const totalMs = Math.round(performance.now() - totalStart);
  const failed = summary.filter(item => !item.ok);

  console.log('\n=== 门禁汇总 ===');
  for (const item of summary) {
    console.log(`${item.ok ? 'PASS' : 'FAIL'} | exit=${item.code} | ${item.durationMs} ms | ${item.name}`);
  }
  console.log(`总耗时：${totalMs} ms；失败项：${failed.length}`);

  if (failed.length > 0) {
    console.error(`失败项列表：${failed.map(item => `${item.name}(exit=${item.code})`).join(', ')}`);
    process.exitCode = 1;
  }
}

const isMainModule = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  await main();
}
