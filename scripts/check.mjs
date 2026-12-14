import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, open, readdir, readFile, realpath, stat } from 'node:fs/promises';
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

export const DEFAULT_MAX_TEXT_SCAN_BYTES = 5 * 1024 * 1024;

export const REQUIRED_PACKAGE_ENTRIES = Object.freeze([
  'extension/manifest.json',
  'extension/workbench.html',
  'extension/features/registry.json'
]);

export const EXCLUDED_SCAN_DIRS = new Set([
  '.git',
  '.worktrees',
  'node_modules',
  'ui-src/node_modules'
]);

export function computeCanaryDigest(ruleName, rawMatch) {
  return createHash('sha256').update(`${ruleName}\0${rawMatch}`).digest('hex');
}

// 仅对已核验的受控单测人工合成探针按「精确文件 + 规则名 + 匹配值 SHA-256」放行，
// 严禁按整文件或整条规则宽泛豁免；同一文件内新增未登记的同类匹配仍必须阻断。
export const CONTROLLED_SYNTHETIC_CANARIES = new Map([
  [
    'tests/page-live-unlock-contracts.test.mjs',
    new Set(['bf41770965624e93cbbc03b3656e618ee8b45ed2d87cca12e4482144de981d1f'])
  ],
  [
    'tests/page-transport-and-crypto.test.mjs',
    new Set(['bf41770965624e93cbbc03b3656e618ee8b45ed2d87cca12e4482144de981d1f'])
  ],
  [
    'tests/page-workbench.test.mjs',
    new Set(['b6208f5457d637a24d33361631c3266fd367c6a3904c483426408dbe1dddb7f0'])
  ],
  [
    'tests/session-diagnostics.test.mjs',
    new Set([
      '642bd6187f870ca9d1f3cd7ae9c7f8503fd209cfa4a9b093dbeb6fa491f197e8',
      '40c5d695836395d60f7f956b9672961080aa1012dc4f30a3bdbcb925ee3e428a',
      '964d391a8f4db9b84fabb35c8f821a7c5ea2828104e07c475856fb1ff7e015ee',
      '56c713930524291ecbc4d2638a00951bb9b697cd991712357b3186cca24f7447',
      'b611270e0e091126b55b662793ad5f67a4572eb2abe57bf9651aea289799fde5'
    ])
  ],
  [
    'tests/wave6-code-review-fixes.test.mjs',
    new Set(['91aea9fd39d0ba803f76dc1c3bb0303b7236e104a873b27d94e778db8e7d5799'])
  ],
  [
    'tests/wave8-live-protocol-fixes.test.mjs',
    new Set([
      '642bd6187f870ca9d1f3cd7ae9c7f8503fd209cfa4a9b093dbeb6fa491f197e8',
      '964d391a8f4db9b84fabb35c8f821a7c5ea2828104e07c475856fb1ff7e015ee'
    ])
  ]
]);

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.eot', '.otf', '.wasm',
  '.pdf', '.zip', '.gz', '.7z', '.tar', '.exe', '.dll', '.bin'
]);

const SAFE_ENV_TEMPLATE_NAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template'
]);

const FORBIDDEN_KEY_EXTENSIONS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks']);
const FORBIDDEN_KEY_BASENAMES = new Set(['id_rsa', 'id_ed25519', 'id_ecdsa']);

const EXTENSION_FORBIDDEN_EXTENSIONS = new Set([
  '.map', '.ts', '.tsx', '.bak', '.orig', '.tmp', '.log', '.zip', '.tar', '.gz', '.7z'
]);
const EXTENSION_FORBIDDEN_BASENAMES = new Set(['.ds_store', 'thumbs.db']);

export const APPROVED_RELEASE_BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2'
]);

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

const SECRET_RULES = [
  {
    name: 'secret-cookie-c-user',
    regex: /\bc_user\s*=\s*(\d+)\b/gi,
    check: match => !isAllowedPlaceholder(match[1]),
    detail: '检测到疑似真实 c_user Cookie'
  },
  {
    name: 'secret-cookie-xs',
    regex: /\bxs=([A-Za-z0-9%_.:-]{6,})/g,
    check: match => !isAllowedPlaceholder(match[1]),
    detail: '检测到疑似真实 xs Cookie'
  },
  {
    name: 'secret-meta-access-token',
    regex: /\bEAA[A-Za-z0-9_-]{40,}\b/g,
    check: match => !isAllowedPlaceholder(match[0]),
    detail: '检测到疑似真实 Meta Access Token'
  },
  {
    name: 'secret-meta-fb-dtsg',
    regex: /\bfb_dtsg\s*=\s*(NA[A-Za-z0-9%_.:-]{20,})/g,
    check: match => !isAllowedPlaceholder(match[1]),
    detail: '检测到疑似真实 Meta fb_dtsg 会话令牌'
  },
  {
    name: 'secret-pwd-browser-envelope',
    regex: /#PWD_BROWSER:\d+:\d+:/g,
    check: () => true,
    detail: '检测到 #PWD_BROWSER 密码信封特征'
  },
  {
    name: 'secret-auth-bearer-header',
    regex: /Authorization\s*:\s*Bearer\s+([A-Za-z0-9._-]{20,})/gi,
    check: match => !isAllowedPlaceholder(match[1]),
    detail: '检测到疑似真实 Authorization Bearer 凭证'
  },
  {
    name: 'secret-two-step-encrypted-context',
    regex: /(?:\\?["'])?(?:encrypted_context|encryptedContext)(?:\\?["'])?\s*[:=]\s*\\?["']([A-Za-z0-9+/=_-]{40,})\\?["']/g,
    check: match => !isAllowedPlaceholder(match[1]),
    detail: '检测到疑似真实 2FA encrypted_context 载荷'
  },
  {
    name: 'secret-two-step-shared-prefs',
    regex: /(?:\\?["'])?shared_prefs_data(?:\\?["'])?\s*[:=]\s*\\?["']([A-Za-z0-9+/=_-]{40,})\\?["']/g,
    check: match => !isAllowedPlaceholder(match[1]),
    detail: '检测到疑似真实 2FA shared_prefs_data 载荷'
  }
];

function isReleaseAssetPath(relPath) {
  return relPath.startsWith('extension/');
}

async function walkReleaseFiles(rootDir, { excludedDirs = EXCLUDED_SCAN_DIRS } = {}) {
  const out = [];
  const symlinks = [];
  if (!existsSync(rootDir)) return { files: out, symlinks };

  async function visit(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = toPosixRelative(rootDir, fullPath);
      if (entry.isSymbolicLink()) {
        symlinks.push({ fullPath, relPath, name: entry.name });
        continue;
      }
      if (entry.isDirectory()) {
        if (excludedDirs.has(relPath)) continue;
        await visit(fullPath);
      } else if (entry.isFile()) {
        out.push({ fullPath, relPath, name: entry.name });
      }
    }
  }

  await visit(rootDir);
  return { files: out, symlinks };
}

async function hasNulInHead(filePath, sampleBytes = 8192) {
  let handle;
  try {
    handle = await open(filePath, 'r');
    const buf = Buffer.allocUnsafe(sampleBytes);
    const { bytesRead } = await handle.read(buf, 0, sampleBytes, 0);
    return buf.subarray(0, bytesRead).includes(0);
  } finally {
    await handle?.close();
  }
}

async function readTextForScan(filePath, maxFileBytes) {
  const ext = path.extname(filePath).toLowerCase();
  const fileStat = await stat(filePath);
  if (BINARY_EXTENSIONS.has(ext)) {
    return { kind: 'binary', bytes: fileStat.size };
  }
  if (fileStat.size > maxFileBytes) {
    if (await hasNulInHead(filePath)) {
      return { kind: 'binary', bytes: fileStat.size };
    }
    return { kind: 'skipped-large-text', bytes: fileStat.size, limitBytes: maxFileBytes };
  }
  const rawBuffer = await readFile(filePath);
  if (rawBuffer.includes(0)) {
    return { kind: 'binary', bytes: rawBuffer.length };
  }
  return { kind: 'text', text: rawBuffer.toString('utf8'), bytes: rawBuffer.length };
}

function scanTextLinesWithSecretRules(relPath, text, { allowedCanaryDigests = null, rulePrefix = '' } = {}) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    for (const rule of SECRET_RULES) {
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(line)) !== null) {
        if (!rule.check(match)) continue;
        if (allowedCanaryDigests && allowedCanaryDigests.has(computeCanaryDigest(rule.name, match[0]))) {
          continue;
        }
        findings.push({
          file: relPath,
          line: index + 1,
          rule: `${rulePrefix}${rule.name}`,
          detail: rulePrefix ? `构建产物可提取文本：${rule.detail}` : rule.detail
        });
      }
    }
  }
  return findings;
}

export async function scanSecretLeaks(
  rootDir,
  {
    maxFileBytes = DEFAULT_MAX_TEXT_SCAN_BYTES,
    excludedDirs = EXCLUDED_SCAN_DIRS,
    controlledCanaries = CONTROLLED_SYNTHETIC_CANARIES
  } = {}
) {
  const findings = [];
  const skipped = [];
  const { files } = await walkReleaseFiles(rootDir, { excludedDirs });

  for (const { fullPath, relPath } of files) {
    const inspected = await readTextForScan(fullPath, maxFileBytes);
    if (inspected.kind === 'skipped-large-text') {
      skipped.push({
        file: relPath,
        bytes: inspected.bytes,
        limitBytes: inspected.limitBytes,
        reason: 'large-text-exceeds-limit'
      });
      if (isReleaseAssetPath(relPath)) {
        findings.push({
          file: relPath,
          line: 1,
          rule: 'release-asset-scan-incomplete',
          detail: '发布目录文本文件超出扫描上限，扫描不完整，阻断放行'
        });
      }
      continue;
    }
    if (inspected.kind === 'binary') {
      if (isReleaseAssetPath(relPath)) {
        if (inspected.bytes > maxFileBytes) {
          skipped.push({
            file: relPath,
            bytes: inspected.bytes,
            limitBytes: maxFileBytes,
            reason: 'release-binary-exceeds-limit'
          });
          findings.push({
            file: relPath,
            line: 1,
            rule: 'release-asset-scan-incomplete',
            detail: '发布目录二进制文件超出扫描上限，扫描不完整，阻断放行'
          });
        } else {
          const rawBuffer = await readFile(fullPath);
          const extracted = extractPrintableAsciiStrings(rawBuffer).join('\n');
          if (extracted.length > 0) {
            const binaryHits = scanTextLinesWithSecretRules(relPath, extracted);
            for (const hit of binaryHits) {
              findings.push({ ...hit, line: 1 });
            }
          }
        }
      }
      continue;
    }

    const allowedCanaryDigests = controlledCanaries.get(relPath) ?? null;
    findings.push(...scanTextLinesWithSecretRules(relPath, inspected.text, { allowedCanaryDigests }));
  }

  return { ok: findings.length === 0, findings, skipped };
}

function maskCssBlockCommentsPreserveLines(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\r\n]/g, ' '));
}

function extractPrintableAsciiStrings(buffer, minLength = 16) {
  const strings = [];
  let start = -1;
  for (let i = 0; i < buffer.length; i++) {
    const byte = buffer[i];
    const isPrintable = byte >= 0x20 && byte <= 0x7e;
    if (isPrintable) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      if (i - start >= minLength) {
        strings.push(buffer.subarray(start, i).toString('ascii'));
      }
      start = -1;
    }
  }
  if (start !== -1 && buffer.length - start >= minLength) {
    strings.push(buffer.subarray(start).toString('ascii'));
  }
  return strings;
}

function resolveSafeLocalPath(baseDir, rawRef) {
  if (typeof rawRef !== 'string') return { ok: false, reason: 'invalid' };
  const trimmed = rawRef.trim();
  if (!trimmed) return { ok: false, reason: 'empty' };
  if (/^(?:https?:|\/\/|data:|blob:|javascript:)/i.test(trimmed)) {
    return { ok: false, reason: 'remote-or-scheme' };
  }
  const cleanRef = trimmed.split(/[?#]/)[0];
  if (!cleanRef || cleanRef.startsWith('/') || path.isAbsolute(cleanRef)) {
    return { ok: false, reason: 'absolute-path' };
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, cleanRef);
  const relative = path.relative(resolvedBase, resolvedTarget);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return { ok: false, reason: 'traversal' };
  }
  return { ok: true, fullPath: resolvedTarget, relative };
}

const REMOTE_ASSET_JS_PATTERNS = [
  /https?:\/\/(?!www\.w3\.org\/)[^\s"'`<>()\\]+\.(?:js|mjs|cjs|css|woff2?|ttf|otf|eot|png|jpe?g|webp|gif|svg|ico|wasm)(?:[?#][^\s"'`<>()\\]*)?/gi,
  /https?:\/\/(?:fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|cdn\.tailwindcss\.com|ajax\.googleapis\.com|www\.googletagmanager\.com|www\.google-analytics\.com|browser\.sentry-cdn\.com|ingest\.sentry\.io)(?:\/|\b)/gi,
  /\bimport\s*\(\s*['"`]\s*(?:https?:|\/\/)/gi,
  /\b(?:fetch|sendBeacon|EventSource|WebSocket)\s*\(\s*['"`]\s*(?:https?:|wss?:|\/\/)/gi,
  /\burl\s*\(\s*['"`]?\s*(?:https?:|\/\/)/gi,
  /@import\s+(?:url\s*\(\s*)?['"`]?\s*(?:https?:|\/\/)/gi
];

function scanArtifactRemoteResources(relPath, ext, text) {
  const findings = [];
  if (ext === '.html' || ext === '.htm') {
    const lines = text.split(/\r?\n/);
    const remoteTagAttrRegex = /<(?:script|link|img|iframe|source|audio|video)\b[^>]*\b(?:src|href)\s*=\s*['"]\s*(?:https?:|\/\/)/gi;
    for (let index = 0; index < lines.length; index++) {
      remoteTagAttrRegex.lastIndex = 0;
      if (remoteTagAttrRegex.test(lines[index])) {
        findings.push({
          file: relPath,
          line: index + 1,
          rule: 'artifact-remote-resource',
          detail: 'HTML 产物包含远程外部资源引用'
        });
      }
    }
    return findings;
  }

  if (ext === '.css') {
    const masked = maskCssBlockCommentsPreserveLines(text);
    const lines = masked.split(/\r?\n/);
    const cssRemoteRegex = /@import\s+(?:url\s*\(\s*)?['"]?\s*(?:https?:|\/\/)|\burl\s*\(\s*['"]?\s*(?:https?:|\/\/)/gi;
    for (let index = 0; index < lines.length; index++) {
      cssRemoteRegex.lastIndex = 0;
      if (cssRemoteRegex.test(lines[index])) {
        findings.push({
          file: relPath,
          line: index + 1,
          rule: 'artifact-remote-resource',
          detail: 'CSS 产物包含远程外部资源引用'
        });
      }
    }
    return findings;
  }

  if (ext === '.svg') {
    const lines = text.split(/\r?\n/);
    const svgRemoteRegex = /<(?:image|script|use)\b[^>]*\b(?:xlink:)?href\s*=\s*['"]\s*(?:https?:|\/\/)|\burl\s*\(\s*['"]?\s*(?:https?:|\/\/)/gi;
    for (let index = 0; index < lines.length; index++) {
      svgRemoteRegex.lastIndex = 0;
      if (svgRemoteRegex.test(lines[index])) {
        findings.push({
          file: relPath,
          line: index + 1,
          rule: 'artifact-remote-resource',
          detail: 'SVG 产物包含远程外部资源引用'
        });
      }
    }
    return findings;
  }

  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      for (const pattern of REMOTE_ASSET_JS_PATTERNS) {
        pattern.lastIndex = 0;
        if (pattern.test(line)) {
          findings.push({
            file: relPath,
            line: index + 1,
            rule: 'artifact-remote-resource',
            detail: 'JS 产物包含远程外部资源或 CDN 引用'
          });
          break;
        }
      }
    }
  }

  return findings;
}

async function inspectRegularFileInside(baseDir, fullPath) {
  let entryStat;
  try {
    entryStat = await lstat(fullPath);
  } catch {
    return { ok: false, reason: 'missing' };
  }
  if (!entryStat.isFile()) {
    return { ok: false, reason: 'not-regular-file' };
  }
  try {
    const [realBase, realTarget] = await Promise.all([realpath(baseDir), realpath(fullPath)]);
    const relative = path.relative(realBase, realTarget);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return { ok: false, reason: 'escaped-base' };
    }
  } catch {
    return { ok: false, reason: 'unresolvable' };
  }
  return { ok: true, size: entryStat.size };
}

export async function scanForbiddenAndPackage(
  rootDir,
  {
    maxFileBytes = DEFAULT_MAX_TEXT_SCAN_BYTES,
    excludedDirs = EXCLUDED_SCAN_DIRS,
    requireReleaseEntries = true
  } = {}
) {
  const findings = [];
  const skipped = [];
  const { files, symlinks } = await walkReleaseFiles(rootDir, { excludedDirs });

  // 1. 独立禁入文件检查（不依赖 .gitignore）
  for (const { relPath } of symlinks) {
    if (isReleaseAssetPath(relPath)) {
      findings.push({
        file: relPath,
        line: 1,
        rule: 'package-forbidden-extension-symlink',
        detail: '扩展发布目录禁止包含符号链接'
      });
    }
  }

  for (const { relPath, name } of files) {
    const lowerName = name.toLowerCase();
    const ext = path.extname(lowerName);

    if (ext === '.har') {
      findings.push({
        file: relPath,
        line: 1,
        rule: 'forbidden-file-har',
        detail: '检测到禁入抓包文件（.har）'
      });
    } else if (/^system\.collections\./i.test(name)) {
      findings.push({
        file: relPath,
        line: 1,
        rule: 'forbidden-file-capture-dump',
        detail: '检测到禁入序列化抓包残余文件'
      });
    } else if ((lowerName === '.env' || lowerName.startsWith('.env.')) && !SAFE_ENV_TEMPLATE_NAMES.has(lowerName)) {
      findings.push({
        file: relPath,
        line: 1,
        rule: 'forbidden-file-env',
        detail: '检测到禁入环境配置文件（.env）'
      });
    } else if (FORBIDDEN_KEY_EXTENSIONS.has(ext) || FORBIDDEN_KEY_BASENAMES.has(lowerName)) {
      findings.push({
        file: relPath,
        line: 1,
        rule: 'forbidden-file-private-key',
        detail: '检测到禁入私钥或证书文件'
      });
    }

    if (isReleaseAssetPath(relPath)) {
      if (
        relPath.includes('/node_modules/') ||
        EXTENSION_FORBIDDEN_EXTENSIONS.has(ext) ||
        EXTENSION_FORBIDDEN_BASENAMES.has(lowerName)
      ) {
        findings.push({
          file: relPath,
          line: 1,
          rule: 'package-forbidden-extension-file',
          detail: '扩展发布目录包含禁入文件'
        });
      }
    }
  }

  // 2. 扩展打包清单与必需入口完整性检查（发布默认 fail-closed）
  const extensionDir = path.join(rootDir, 'extension');
  const manifestPath = path.join(extensionDir, 'manifest.json');
  const manifestCheck = await inspectRegularFileInside(extensionDir, manifestPath);
  if (!manifestCheck.ok) {
    if (manifestCheck.reason !== 'missing' || requireReleaseEntries) {
      findings.push({
        file: 'extension/manifest.json',
        line: 1,
        rule: manifestCheck.reason === 'missing' ? 'package-manifest-missing' : 'package-manifest-not-regular-file',
        detail:
          manifestCheck.reason === 'missing'
            ? '扩展必需清单文件 extension/manifest.json 缺失'
            : '扩展清单 extension/manifest.json 必须为发布目录内的普通文件'
      });
    }
  } else {
    try {
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
        findings.push({
          file: 'extension/manifest.json',
          line: 1,
          rule: 'package-manifest-invalid',
          detail: 'extension/manifest.json 根值必须为 JSON 对象'
        });
      } else {
        const declaredRefs = [];
        if (typeof manifest?.background?.service_worker === 'string' && manifest.background.service_worker.trim()) {
          declaredRefs.push(manifest.background.service_worker);
        } else {
          findings.push({
            file: 'extension/manifest.json',
            line: 1,
            rule: 'package-manifest-missing-asset',
            detail: '扩展清单缺少有效的 background.service_worker 声明'
          });
        }

        if (manifest?.icons && typeof manifest.icons === 'object' && !Array.isArray(manifest.icons)) {
          const iconValues = Object.values(manifest.icons);
          if (iconValues.length === 0) {
            findings.push({
              file: 'extension/manifest.json',
              line: 1,
              rule: 'package-manifest-missing-asset',
              detail: '扩展清单 icons 声明不能为空'
            });
          }
          for (const iconPath of iconValues) {
            if (typeof iconPath !== 'string' || !iconPath.trim()) {
              findings.push({
                file: 'extension/manifest.json',
                line: 1,
                rule: 'package-manifest-invalid-path',
                detail: '扩展清单 icons 包含非法路径值'
              });
            } else {
              declaredRefs.push(iconPath);
            }
          }
        } else {
          findings.push({
            file: 'extension/manifest.json',
            line: 1,
            rule: 'package-manifest-missing-asset',
            detail: '扩展清单缺少有效的 icons 声明'
          });
        }

        if (manifest?.action?.default_icon !== undefined) {
          if (typeof manifest.action.default_icon === 'string') {
            declaredRefs.push(manifest.action.default_icon);
          } else if (
            manifest.action.default_icon &&
            typeof manifest.action.default_icon === 'object' &&
            !Array.isArray(manifest.action.default_icon)
          ) {
            for (const iconPath of Object.values(manifest.action.default_icon)) {
              if (typeof iconPath !== 'string' || !iconPath.trim()) {
                findings.push({
                  file: 'extension/manifest.json',
                  line: 1,
                  rule: 'package-manifest-invalid-path',
                  detail: '扩展清单 action.default_icon 包含非法路径值'
                });
              } else {
                declaredRefs.push(iconPath);
              }
            }
          } else {
            findings.push({
              file: 'extension/manifest.json',
              line: 1,
              rule: 'package-manifest-invalid-path',
              detail: '扩展清单 action.default_icon 结构无效'
            });
          }
        }

        for (const ref of declaredRefs) {
          const resolved = resolveSafeLocalPath(extensionDir, ref);
          if (!resolved.ok) {
            findings.push({
              file: 'extension/manifest.json',
              line: 1,
              rule: 'package-manifest-invalid-path',
              detail: '扩展清单声明了非法的资源路径'
            });
          } else {
            const assetCheck = await inspectRegularFileInside(extensionDir, resolved.fullPath);
            if (!assetCheck.ok) {
              findings.push({
                file: 'extension/manifest.json',
                line: 1,
                rule: 'package-manifest-missing-asset',
                detail: '扩展清单声明的本地资源缺失或非发布目录内普通文件'
              });
            }
          }
        }
      }
    } catch {
      findings.push({
        file: 'extension/manifest.json',
        line: 1,
        rule: 'package-manifest-invalid',
        detail: '无法解析 extension/manifest.json'
      });
    }
  }

  const workbenchHtmlPath = path.join(extensionDir, 'workbench.html');
  const htmlCheck = await inspectRegularFileInside(extensionDir, workbenchHtmlPath);
  if (!htmlCheck.ok) {
    if (htmlCheck.reason !== 'missing' || requireReleaseEntries) {
      findings.push({
        file: 'extension/workbench.html',
        line: 1,
        rule: htmlCheck.reason === 'missing' ? 'package-html-missing' : 'package-html-not-regular-file',
        detail:
          htmlCheck.reason === 'missing'
            ? '工作台必需入口文件 extension/workbench.html 缺失'
            : '工作台入口 extension/workbench.html 必须为发布目录内的普通文件'
      });
    }
  } else {
    const htmlText = await readFile(workbenchHtmlPath, 'utf8');
    const lines = htmlText.split(/\r?\n/);
    const scriptTagRegex = /<script\b([^>]*)>/gi;
    const linkTagRegex = /<link\b([^>]*)>/gi;
    const attrValue = (attrs, name) => {
      const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attrs);
      return m ? (m[1] ?? m[2] ?? '').trim() : null;
    };

    let validLocalScriptCount = 0;
    let validLocalStylesheetCount = 0;

    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];

      scriptTagRegex.lastIndex = 0;
      let sMatch;
      while ((sMatch = scriptTagRegex.exec(line)) !== null) {
        const src = attrValue(sMatch[1], 'src');
        if (!src || /^(?:https?:|\/\/)/i.test(src)) continue; // 远程资源由产物检查统一拦截
        const resolved = resolveSafeLocalPath(extensionDir, src);
        const assetCheck = resolved.ok ? await inspectRegularFileInside(extensionDir, resolved.fullPath) : { ok: false };
        const scriptExt = resolved.ok ? path.extname(resolved.fullPath).toLowerCase() : '';
        if (!resolved.ok || !assetCheck.ok || (scriptExt !== '.js' && scriptExt !== '.mjs')) {
          findings.push({
            file: 'extension/workbench.html',
            line: index + 1,
            rule: 'package-html-missing-asset',
            detail: '工作台入口 HTML 引用的本地脚本缺失、类型非法或非普通文件'
          });
        } else {
          validLocalScriptCount++;
        }
      }

      linkTagRegex.lastIndex = 0;
      let lMatch;
      while ((lMatch = linkTagRegex.exec(line)) !== null) {
        const href = attrValue(lMatch[1], 'href');
        if (!href || /^(?:https?:|\/\/)/i.test(href)) continue;
        const rel = (attrValue(lMatch[1], 'rel') ?? '').toLowerCase();
        const isStylesheet = rel.split(/\s+/).includes('stylesheet');
        const resolved = resolveSafeLocalPath(extensionDir, href);
        const assetCheck = resolved.ok ? await inspectRegularFileInside(extensionDir, resolved.fullPath) : { ok: false };
        const linkExt = resolved.ok ? path.extname(resolved.fullPath).toLowerCase() : '';
        if (!resolved.ok || !assetCheck.ok || (isStylesheet && linkExt !== '.css')) {
          findings.push({
            file: 'extension/workbench.html',
            line: index + 1,
            rule: 'package-html-missing-asset',
            detail: '工作台入口 HTML 引用的本地样式或资源缺失、类型非法或非普通文件'
          });
        } else if (isStylesheet) {
          validLocalStylesheetCount++;
        }
      }
    }

    if (requireReleaseEntries && validLocalScriptCount === 0) {
      findings.push({
        file: 'extension/workbench.html',
        line: 1,
        rule: 'package-html-missing-script',
        detail: '工作台入口 HTML 缺少必需的本地 JS 脚本引用'
      });
    }
    if (requireReleaseEntries && validLocalStylesheetCount === 0) {
      findings.push({
        file: 'extension/workbench.html',
        line: 1,
        rule: 'package-html-missing-stylesheet',
        detail: '工作台入口 HTML 缺少必需的本地 CSS 样式表引用'
      });
    }

    const inlineScriptRegex = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
    let inlineMatch;
    while ((inlineMatch = inlineScriptRegex.exec(htmlText)) !== null) {
      if (inlineMatch[1].trim().length > 0) {
        const line = htmlText.slice(0, inlineMatch.index).split(/\r?\n/).length;
        findings.push({
          file: 'extension/workbench.html',
          line,
          rule: 'artifact-inline-script',
          detail: '工作台入口 HTML 包含违反 MV3 CSP 的内联脚本'
        });
      }
    }
  }

  const registryPath = path.join(extensionDir, 'features', 'registry.json');
  const registryCheck = await inspectRegularFileInside(extensionDir, registryPath);
  if (!registryCheck.ok) {
    if (registryCheck.reason !== 'missing' || requireReleaseEntries) {
      findings.push({
        file: 'extension/features/registry.json',
        line: 1,
        rule: registryCheck.reason === 'missing' ? 'package-registry-missing' : 'package-registry-not-regular-file',
        detail:
          registryCheck.reason === 'missing'
            ? '功能必需注册表 extension/features/registry.json 缺失'
            : '功能注册表 extension/features/registry.json 必须为发布目录内的普通文件'
      });
    }
  } else {
    try {
      const entries = JSON.parse(await readFile(registryPath, 'utf8'));
      const featuresDir = path.join(extensionDir, 'features');
      if (!Array.isArray(entries) || entries.length === 0) {
        findings.push({
          file: 'extension/features/registry.json',
          line: 1,
          rule: 'package-registry-invalid-shape',
          detail: 'extension/features/registry.json 根值必须为非空数组'
        });
      } else {
        for (const entry of entries) {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            findings.push({
              file: 'extension/features/registry.json',
              line: 1,
              rule: 'package-registry-invalid-entry',
              detail: '功能注册表条目必须为对象'
            });
            continue;
          }
          if (typeof entry.module !== 'string' || !entry.module.trim()) {
            findings.push({
              file: 'extension/features/registry.json',
              line: 1,
              rule: 'package-registry-invalid-entry',
              detail: '功能注册表条目缺少有效的 module 字段'
            });
          } else {
            const resolved = resolveSafeLocalPath(featuresDir, entry.module);
            const assetCheck = resolved.ok ? await inspectRegularFileInside(featuresDir, resolved.fullPath) : { ok: false };
            if (!resolved.ok || !assetCheck.ok) {
              findings.push({
                file: 'extension/features/registry.json',
                line: 1,
                rule: 'package-registry-missing-asset',
                detail: '功能注册表声明的模块文件缺失、路径非法或非普通文件'
              });
            }
          }
          if (entry.contracts !== undefined) {
            if (typeof entry.contracts !== 'string' || !entry.contracts.trim()) {
              findings.push({
                file: 'extension/features/registry.json',
                line: 1,
                rule: 'package-registry-invalid-entry',
                detail: '功能注册表条目的 contracts 字段必须为非空字符串'
              });
            } else {
              const resolved = resolveSafeLocalPath(featuresDir, entry.contracts);
              const assetCheck = resolved.ok ? await inspectRegularFileInside(featuresDir, resolved.fullPath) : { ok: false };
              if (!resolved.ok || !assetCheck.ok) {
                findings.push({
                  file: 'extension/features/registry.json',
                  line: 1,
                  rule: 'package-registry-missing-asset',
                  detail: '功能注册表声明的契约文件缺失、路径非法或非普通文件'
                });
              }
            }
          }
        }
      }
    } catch {
      findings.push({
        file: 'extension/features/registry.json',
        line: 1,
        rule: 'package-registry-invalid',
        detail: '无法解析 extension/features/registry.json'
      });
    }
  }

  // 3. 统一发布资产全量检查（覆盖整个 extension/**，含普通扩展子目录内的二进制与构建产物，超限未完成扫描必须阻断放行）
  const releaseFiles = files.filter(({ relPath }) => isReleaseAssetPath(relPath));

  for (const { fullPath, relPath } of releaseFiles) {
    const ext = path.extname(relPath).toLowerCase();
    const fileStat = await stat(fullPath);
    if (fileStat.size > maxFileBytes) {
      skipped.push({
        file: relPath,
        bytes: fileStat.size,
        limitBytes: maxFileBytes,
        reason: 'release-asset-exceeds-limit'
      });
      findings.push({
        file: relPath,
        line: 1,
        rule: 'artifact-scan-incomplete',
        detail: '必需发布资产超出扫描上限，未完成扫描，阻断放行'
      });
      continue;
    }

    const rawBuffer = await readFile(fullPath);
    const isBinary = BINARY_EXTENSIONS.has(ext) || rawBuffer.includes(0);
    if (isBinary) {
      if (!APPROVED_RELEASE_BINARY_EXTENSIONS.has(ext)) {
        findings.push({
          file: relPath,
          line: 1,
          rule: 'package-unapproved-binary-asset',
          detail: '扩展发布目录包含未经批准的二进制文件'
        });
      }
      const extracted = extractPrintableAsciiStrings(rawBuffer).join('\n');
      if (extracted.length > 0) {
        const secretHits = scanTextLinesWithSecretRules(relPath, extracted, { rulePrefix: 'artifact-' });
        for (const hit of secretHits) {
          findings.push({ ...hit, line: 1 });
        }
        for (const pattern of REMOTE_ASSET_JS_PATTERNS) {
          pattern.lastIndex = 0;
          if (pattern.test(extracted)) {
            findings.push({
              file: relPath,
              line: 1,
              rule: 'artifact-remote-resource',
              detail: '二进制发布资产可提取文本包含远程外部资源引用'
            });
            break;
          }
        }
      }
      continue;
    }

    const text = rawBuffer.toString('utf8');
    if (relPath.startsWith('extension/ui-dist/')) {
      findings.push(...scanTextLinesWithSecretRules(relPath, text, { rulePrefix: 'artifact-' }));
    }
    if (
      relPath.startsWith('extension/ui-dist/') ||
      ext === '.html' ||
      ext === '.htm' ||
      ext === '.css' ||
      ext === '.svg'
    ) {
      findings.push(...scanArtifactRemoteResources(relPath, ext, text));
    }
  }

  return { ok: findings.length === 0, findings, skipped };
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

export async function runStaticChecks(rootDir, options = {}) {
  const runTimed = async fn => {
    const start = performance.now();
    const result = await fn();
    return { ...result, durationMs: Math.round(performance.now() - start) };
  };

  const docIdHardcoding = await runTimed(() => scanHardcodedDocIds(rootDir));
  const contractDrift = await runTimed(() => scanContractDrift(rootDir));
  const secretLeaks = await runTimed(() => scanSecretLeaks(rootDir, options));
  const packageAndArtifacts = await runTimed(() => scanForbiddenAndPackage(rootDir, options));
  const chromeQaDrift = await runTimed(() => scanChromeQaDrift(rootDir));
  const issueComments = await runTimed(() => scanIssueCommentsIntegrity(rootDir));

  const findings = [
    ...docIdHardcoding.findings,
    ...contractDrift.findings,
    ...secretLeaks.findings,
    ...packageAndArtifacts.findings,
    ...chromeQaDrift.findings,
    ...issueComments.findings
  ];

  const skipped = [
    ...(secretLeaks.skipped ?? []),
    ...(packageAndArtifacts.skipped ?? [])
  ];

  return {
    ok:
      docIdHardcoding.ok &&
      contractDrift.ok &&
      secretLeaks.ok &&
      packageAndArtifacts.ok &&
      chromeQaDrift.ok &&
      issueComments.ok,
    results: {
      docIdHardcoding,
      contractDrift,
      secretLeaks,
      packageAndArtifacts,
      chromeQaDrift,
      issueComments
    },
    findings,
    skipped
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

export function formatStaticStage(label, result) {
  const status = result.ok ? 'PASS' : 'FAIL';
  const skippedList = Array.isArray(result.skipped) ? result.skipped : [];
  const skipSuffix = skippedList.length > 0 ? `, skipped: ${skippedList.length}` : '';
  const header = `[${status}] ${label} (${result.durationMs ?? 0} ms, findings: ${result.findings.length}${skipSuffix})`;
  const findingLines = result.findings.map(
    finding => `  - ${finding.file}:${finding.line} [${finding.rule}] ${finding.detail}`
  );
  const skippedLines = skippedList.map(
    item => `  - [SKIP] ${item.file} (${item.bytes} bytes > ${item.limitBytes} bytes, reason=${item.reason})`
  );
  return { header, findingLines, skippedLines };
}

function printStaticStage(label, result) {
  const formatted = formatStaticStage(label, result);
  console.log(formatted.header);
  for (const line of formatted.findingLines) {
    console.error(line);
  }
  for (const line of formatted.skippedLines) {
    console.warn(line);
  }
}

function printUsage() {
  console.log([
    '用法：node scripts/check.mjs [--static-only | --unit-only | --help]',
    `  (无参数)        静态门禁扫描 -> 全量单元测试 -> ${CHROME_QA_SCRIPTS.length} 组 Chrome 隔离 QA`,
    '  --static-only   仅执行 6 类静态门禁扫描',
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
  printStaticStage('全仓脱敏泄漏扫描', staticOutcome.results.secretLeaks);
  printStaticStage('禁入文件与打包产物扫描', staticOutcome.results.packageAndArtifacts);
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
      staticOutcome.results.packageAndArtifacts.durationMs +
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
  const skipSummary = staticOutcome.skipped.length > 0 ? `；跳过大文件：${staticOutcome.skipped.length}` : '';
  console.log(`总耗时：${totalMs} ms；失败项：${failed.length}${skipSummary}`);

  if (failed.length > 0) {
    console.error(`失败项列表：${failed.map(item => `${item.name}(exit=${item.code})`).join(', ')}`);
    process.exitCode = 1;
  }
}

const isMainModule = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  await main();
}
