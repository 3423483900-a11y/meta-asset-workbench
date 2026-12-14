import { existsSync } from 'node:fs';
import { lstat, open, readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const MAX_SCAN_BYTES = 5 * 1024 * 1024;
const EXCLUDED_DIRS = new Set(['.git', '.worktrees', '.agents', '.dsh', 'node_modules', 'ui-src/node_modules']);
const SAFE_ENV_NAMES = new Set(['.env.example', '.env.sample', '.env.template']);
const FORBIDDEN_KEY_EXTS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks']);
const FORBIDDEN_KEY_NAMES = new Set(['id_rsa', 'id_ed25519', 'id_ecdsa']);
const EXTENSION_FORBIDDEN_EXTS = new Set(['.map', '.ts', '.tsx', '.bak', '.orig', '.tmp', '.log', '.zip', '.tar', '.gz', '.7z']);
const EXTENSION_FORBIDDEN_NAMES = new Set(['.ds_store', 'thumbs.db']);
const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.eot', '.otf', '.wasm',
  '.pdf', '.zip', '.gz', '.7z', '.tar', '.exe', '.dll', '.bin'
]);
const APPROVED_EXTENSION_BINARIES = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2']);

const SECRET_RULES = [
  { name: 'secret-cookie-c-user', regex: /\bc_user\s*=\s*(\d+)\b/gi, check: m => !isPlaceholder(m[1]), detail: '检测到疑似真实 c_user Cookie' },
  { name: 'secret-cookie-xs', regex: /\bxs=([A-Za-z0-9%_.:-]{6,})/g, check: m => !isPlaceholder(m[1]), detail: '检测到疑似真实 xs Cookie' },
  { name: 'secret-meta-access-token', regex: /\bEAA[A-Za-z0-9_-]{40,}\b/g, check: m => !isPlaceholder(m[0]), detail: '检测到疑似真实 Meta Access Token' },
  { name: 'secret-meta-fb-dtsg', regex: /\bfb_dtsg\s*=\s*(NA[A-Za-z0-9%_.:-]{20,})/g, check: m => !isPlaceholder(m[1]), detail: '检测到疑似真实 Meta fb_dtsg 会话令牌' },
  { name: 'secret-pwd-browser-envelope', regex: /#PWD_BROWSER:\d+:\d+:/g, check: () => true, detail: '检测到 #PWD_BROWSER 密码信封特征' },
  { name: 'secret-auth-bearer-header', regex: /Authorization\s*:\s*Bearer\s+([A-Za-z0-9._-]{20,})/gi, check: m => !isPlaceholder(m[1]), detail: '检测到疑似真实 Authorization Bearer 凭证' },
  {
    name: 'secret-two-step-encrypted-context',
    regex: /(?:\\?["'])?(?:encrypted_context|encryptedContext)(?:\\?["'])?\s*[:=]\s*\\?["']([A-Za-z0-9+/=_-]{40,})\\?["']/g,
    check: m => !isPlaceholder(m[1]),
    detail: '检测到疑似真实 2FA encrypted_context 载荷'
  },
  {
    name: 'secret-two-step-shared-prefs',
    regex: /(?:\\?["'])?shared_prefs_data(?:\\?["'])?\s*[:=]\s*\\?["']([A-Za-z0-9+/=_-]{40,})\\?["']/g,
    check: m => !isPlaceholder(m[1]),
    detail: '检测到疑似真实 2FA shared_prefs_data 载荷'
  }
];

const REMOTE_ASSET_JS_PATTERNS = [
  /https?:\/\/(?!www\.w3\.org\/)[^\s"'`<>()\\]+\.(?:js|mjs|cjs|css|woff2?|ttf|otf|eot|png|jpe?g|webp|gif|svg|ico|wasm)(?:[?#][^\s"'`<>()\\]*)?/gi,
  /https?:\/\/(?:fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|cdn\.tailwindcss\.com|ajax\.googleapis\.com|www\.googletagmanager\.com|www\.google-analytics\.com|browser\.sentry-cdn\.com|ingest\.sentry\.io)(?:\/|\b)/gi,
  /\bimport\s*\(\s*['"`]\s*(?:https?:|\/\/)/gi,
  /\b(?:fetch|sendBeacon|EventSource|WebSocket)\s*\(\s*['"`]\s*(?:https?:|wss?:|\/\/)/gi,
  /\burl\s*\(\s*['"`]?\s*(?:https?:|\/\/)/gi,
  /@import\s+(?:url\s*\(\s*)?['"`]?\s*(?:https?:|\/\/)/gi
];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date(Date.UTC(2026, 0, 1));
  const year = Math.max(1980, d.getFullYear());
  const dosTime = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data, mtime } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const compressed = deflateRawSync(data, { level: 9 });
    const useDeflate = compressed.length < data.length;
    const payload = useDeflate ? compressed : data;
    const method = useDeflate ? 8 : 0;
    const { dosTime, dosDate } = toDosDateTime(mtime);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBytes, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + payload.length;
  }

  const cdBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

function isPlaceholder(value) {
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

function toPosixRelative(rootDir, fullPath) {
  return path.relative(rootDir, fullPath).split(path.sep).join('/');
}

async function walkTree(rootDir, { excludedDirs = EXCLUDED_DIRS } = {}) {
  const files = [];
  const symlinks = [];
  if (!existsSync(rootDir)) return { files, symlinks };

  async function visit(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = toPosixRelative(rootDir, fullPath);
      if (entry.isSymbolicLink()) {
        symlinks.push({ fullPath, relPath, name: entry.name });
      } else if (entry.isDirectory()) {
        if (!excludedDirs.has(relPath)) await visit(fullPath);
      } else if (entry.isFile()) {
        files.push({ fullPath, relPath, name: entry.name });
      }
    }
  }

  await visit(rootDir);
  return { files, symlinks };
}

async function inspectRegularFileInside(baseDir, fullPath) {
  let entryStat;
  try {
    entryStat = await lstat(fullPath);
  } catch {
    return { ok: false, reason: 'missing' };
  }
  if (!entryStat.isFile()) return { ok: false, reason: 'not-regular-file' };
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

function resolveSafeLocalPath(baseDir, rawRef) {
  if (typeof rawRef !== 'string') return { ok: false };
  const trimmed = rawRef.trim();
  if (!trimmed || /^(?:https?:|\/\/|data:|blob:|javascript:)/i.test(trimmed)) return { ok: false };
  const cleanRef = trimmed.split(/[?#]/)[0];
  if (!cleanRef || cleanRef.startsWith('/') || path.isAbsolute(cleanRef)) return { ok: false };
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, cleanRef);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { ok: false };
  return { ok: true, fullPath: resolvedTarget };
}

function extractPrintableAsciiStrings(buffer, minLength = 16) {
  const out = [];
  let start = -1;
  for (let i = 0; i < buffer.length; i++) {
    const b = buffer[i];
    if (b >= 0x20 && b <= 0x7e) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      if (i - start >= minLength) out.push(buffer.subarray(start, i).toString('ascii'));
      start = -1;
    }
  }
  if (start !== -1 && buffer.length - start >= minLength) {
    out.push(buffer.subarray(start).toString('ascii'));
  }
  return out;
}

function scanTextForSecrets(relPath, text, findings) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of SECRET_RULES) {
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(line)) !== null) {
        if (rule.check(match)) {
          findings.push({ file: relPath, line: i + 1, rule: rule.name, detail: rule.detail });
        }
      }
    }
  }
}

function scanRemoteResources(relPath, ext, text, findings) {
  const lines = text.split(/\r?\n/);
  if (ext === '.html' || ext === '.htm') {
    const re = /<(?:script|link|img|iframe|source|audio|video)\b[^>]*\b(?:src|href)\s*=\s*['"]\s*(?:https?:|\/\/)/gi;
    lines.forEach((line, idx) => {
      re.lastIndex = 0;
      if (re.test(line)) findings.push({ file: relPath, line: idx + 1, rule: 'remote-resource', detail: 'HTML 包含远程外部资源引用' });
    });
  } else if (ext === '.css') {
    const masked = text.replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\r\n]/g, ' '));
    const re = /@import\s+(?:url\s*\(\s*)?['"]?\s*(?:https?:|\/\/)|\burl\s*\(\s*['"]?\s*(?:https?:|\/\/)/gi;
    masked.split(/\r?\n/).forEach((line, idx) => {
      re.lastIndex = 0;
      if (re.test(line)) findings.push({ file: relPath, line: idx + 1, rule: 'remote-resource', detail: 'CSS 包含远程外部资源引用' });
    });
  } else if (ext === '.svg') {
    const re = /<(?:image|script|use)\b[^>]*\b(?:xlink:)?href\s*=\s*['"]\s*(?:https?:|\/\/)|\burl\s*\(\s*['"]?\s*(?:https?:|\/\/)/gi;
    lines.forEach((line, idx) => {
      re.lastIndex = 0;
      if (re.test(line)) findings.push({ file: relPath, line: idx + 1, rule: 'remote-resource', detail: 'SVG 包含远程外部资源引用' });
    });
  } else if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    lines.forEach((line, idx) => {
      for (const pattern of REMOTE_ASSET_JS_PATTERNS) {
        pattern.lastIndex = 0;
        if (pattern.test(line)) {
          findings.push({ file: relPath, line: idx + 1, rule: 'remote-resource', detail: 'JS 产物包含远程外部资源或 CDN 引用' });
          break;
        }
      }
    });
  }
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

async function validateRepositoryAndExtension(repoRoot) {
  const findings = [];
  const extensionDir = path.join(repoRoot, 'extension');
  const { files, symlinks } = await walkTree(repoRoot);

  for (const { relPath } of symlinks) {
    if (relPath.startsWith('extension/')) {
      findings.push({ file: relPath, line: 1, rule: 'forbidden-symlink', detail: '扩展目录禁止包含符号链接' });
    }
  }

  const releaseFiles = [];

  for (const { fullPath, relPath, name } of files) {
    const lowerName = name.toLowerCase();
    const ext = path.extname(lowerName);
    const inExtension = relPath.startsWith('extension/');

    if (ext === '.har') {
      findings.push({ file: relPath, line: 1, rule: 'forbidden-har', detail: '检测到禁入抓包文件（.har）' });
    } else if (/^system\.collections\./i.test(name)) {
      findings.push({ file: relPath, line: 1, rule: 'forbidden-capture-dump', detail: '检测到禁入序列化抓包残余文件' });
    } else if ((lowerName === '.env' || lowerName.startsWith('.env.')) && !SAFE_ENV_NAMES.has(lowerName)) {
      findings.push({ file: relPath, line: 1, rule: 'forbidden-env', detail: '检测到禁入环境配置文件（.env）' });
    } else if (FORBIDDEN_KEY_EXTS.has(ext) || FORBIDDEN_KEY_NAMES.has(lowerName)) {
      findings.push({ file: relPath, line: 1, rule: 'forbidden-key', detail: '检测到禁入私钥或证书文件' });
    }

    if (inExtension) {
      if (relPath.includes('/node_modules/') || EXTENSION_FORBIDDEN_EXTS.has(ext) || EXTENSION_FORBIDDEN_NAMES.has(lowerName)) {
        findings.push({ file: relPath, line: 1, rule: 'extension-forbidden-file', detail: '扩展目录包含禁入文件（如 .map / .ts / .log / 归档等）' });
      }
      releaseFiles.push({ fullPath, relPath, ext });
    }

    const fileStat = await stat(fullPath);
    if (fileStat.size > MAX_SCAN_BYTES) {
      if (!(await hasNulInHead(fullPath)) && inExtension) {
        findings.push({ file: relPath, line: 1, rule: 'scan-incomplete', detail: '扩展文本文件超出扫描上限，阻断打包' });
      }
      continue;
    }

    if (BINARY_EXTS.has(ext)) {
      if (inExtension) {
        if (!APPROVED_EXTENSION_BINARIES.has(ext)) {
          findings.push({ file: relPath, line: 1, rule: 'unapproved-binary', detail: '扩展目录包含未批准的二进制文件' });
        }
        const extracted = extractPrintableAsciiStrings(await readFile(fullPath)).join('\n');
        if (extracted) scanTextForSecrets(relPath, extracted, findings);
      }
      continue;
    }

    const buf = await readFile(fullPath);
    if (buf.includes(0)) {
      if (inExtension && !APPROVED_EXTENSION_BINARIES.has(ext)) {
        findings.push({ file: relPath, line: 1, rule: 'unapproved-binary', detail: '扩展目录包含未批准的二进制文件' });
      }
      continue;
    }

    const text = buf.toString('utf8');
    scanTextForSecrets(relPath, text, findings);

    if (inExtension && (relPath.startsWith('extension/ui-dist/') || ext === '.html' || ext === '.htm' || ext === '.css' || ext === '.svg')) {
      scanRemoteResources(relPath, ext, text, findings);
    }
  }

  let manifest = null;
  const manifestPath = path.join(extensionDir, 'manifest.json');
  const manifestCheck = await inspectRegularFileInside(extensionDir, manifestPath);
  if (!manifestCheck.ok) {
    findings.push({ file: 'extension/manifest.json', line: 1, rule: 'manifest-missing', detail: '缺少有效的 extension/manifest.json' });
  } else {
    try {
      manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (manifest.manifest_version !== 3) {
        findings.push({ file: 'extension/manifest.json', line: 1, rule: 'manifest-v3-required', detail: 'manifest_version 必须为 3' });
      }
      const refs = [];
      if (typeof manifest?.background?.service_worker === 'string' && manifest.background.service_worker.trim()) {
        refs.push(manifest.background.service_worker);
      } else {
        findings.push({ file: 'extension/manifest.json', line: 1, rule: 'manifest-missing-sw', detail: '缺少 background.service_worker' });
      }
      if (manifest?.icons && typeof manifest.icons === 'object') {
        for (const p of Object.values(manifest.icons)) refs.push(p);
      }
      for (const ref of refs) {
        const resolved = resolveSafeLocalPath(extensionDir, ref);
        const assetOk = resolved.ok && (await inspectRegularFileInside(extensionDir, resolved.fullPath)).ok;
        if (!assetOk) {
          findings.push({ file: 'extension/manifest.json', line: 1, rule: 'manifest-missing-asset', detail: `声明的资源不存在或路径非法：${String(ref)}` });
        }
      }
    } catch (error) {
      findings.push({ file: 'extension/manifest.json', line: 1, rule: 'manifest-invalid', detail: `无法解析 manifest.json：${error.message}` });
    }
  }

  const htmlPath = path.join(extensionDir, 'workbench.html');
  const htmlCheck = await inspectRegularFileInside(extensionDir, htmlPath);
  if (!htmlCheck.ok) {
    findings.push({ file: 'extension/workbench.html', line: 1, rule: 'html-missing', detail: '缺少 extension/workbench.html' });
  } else {
    const html = await readFile(htmlPath, 'utf8');
    const inlineScript = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = inlineScript.exec(html)) !== null) {
      if (m[1].trim()) findings.push({ file: 'extension/workbench.html', line: 1, rule: 'inline-script', detail: '包含违反 MV3 CSP 的内联脚本' });
    }
    const refRegex = /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
    while ((m = refRegex.exec(html)) !== null) {
      const ref = m[1].trim();
      if (/^(?:https?:|\/\/)/i.test(ref)) continue;
      const resolved = resolveSafeLocalPath(extensionDir, ref);
      const assetOk = resolved.ok && (await inspectRegularFileInside(extensionDir, resolved.fullPath)).ok;
      if (!assetOk) {
        findings.push({ file: 'extension/workbench.html', line: 1, rule: 'html-missing-asset', detail: `本地引用缺失：${ref}` });
      }
    }
  }

  const registryPath = path.join(extensionDir, 'features', 'registry.json');
  const registryCheck = await inspectRegularFileInside(extensionDir, registryPath);
  if (!registryCheck.ok) {
    findings.push({ file: 'extension/features/registry.json', line: 1, rule: 'registry-missing', detail: '缺少 extension/features/registry.json' });
  } else {
    try {
      const entries = JSON.parse(await readFile(registryPath, 'utf8'));
      const featuresDir = path.join(extensionDir, 'features');
      for (const entry of Array.isArray(entries) ? entries : []) {
        for (const field of ['module', 'contracts']) {
          if (!entry?.[field]) continue;
          const resolved = resolveSafeLocalPath(featuresDir, entry[field]);
          const assetOk = resolved.ok && (await inspectRegularFileInside(featuresDir, resolved.fullPath)).ok;
          if (!assetOk) {
            findings.push({ file: 'extension/features/registry.json', line: 1, rule: 'registry-missing-asset', detail: `声明的模块或契约缺失：${entry[field]}` });
          }
        }
      }
    } catch (error) {
      findings.push({ file: 'extension/features/registry.json', line: 1, rule: 'registry-invalid', detail: `无法解析 registry.json：${error.message}` });
    }
  }

  return { ok: findings.length === 0, findings, manifest, releaseFiles };
}

function parseArgs(argv) {
  let checkOnly = false;
  let outPath = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check-only') checkOnly = true;
    else if (arg === '--out' && argv[i + 1]) outPath = argv[++i];
    else if (arg === '--help' || arg === '-h') return { help: true };
    else return { error: `未知参数：${arg}` };
  }
  return { checkOnly, outPath };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(parsed.error);
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    console.log('用法：node scripts/pack-release.mjs [--check-only] [--out <zipPath>]');
    return;
  }

  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const check = await validateRepositoryAndExtension(repoRoot);
  if (!check.ok) {
    console.error(`[FAIL] 发布前安全与完整性检查失败（共 ${check.findings.length} 项）：`);
    for (const f of check.findings) {
      console.error(`  - ${f.file}:${f.line} [${f.rule}] ${f.detail}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`[PASS] 安全与发布完整性检查通过（已核验扩展内 ${check.releaseFiles.length} 个文件，零 .har / .env / .map / 真实凭证 / 外部 CDN 资源）`);
  if (parsed.checkOnly) return;

  const version = String(check.manifest?.version || '2.1.0').trim();
  const outFile = parsed.outPath
    ? path.resolve(repoRoot, parsed.outPath)
    : path.join(repoRoot, `meta-asset-workbench-v${version}.zip`);

  const entries = [];
  for (const { fullPath, relPath } of check.releaseFiles) {
    const entryName = relPath.slice('extension/'.length);
    const [data, fileStat] = await Promise.all([readFile(fullPath), stat(fullPath)]);
    entries.push({ name: entryName, data, mtime: fileStat.mtime });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));

  const zipBuffer = buildZip(entries);
  const tmpFile = `${outFile}.tmp-${process.pid}`;
  await writeFile(tmpFile, zipBuffer);
  await rename(tmpFile, outFile);

  const kb = (zipBuffer.length / 1024).toFixed(1);
  console.log(`[OK] 已生成发布包：${outFile}`);
  console.log(`     名称：${check.manifest.name} v${version} | 包含文件：${entries.length} 个 | 大小：${kb} KB (${zipBuffer.length} bytes)`);
}

await main();
