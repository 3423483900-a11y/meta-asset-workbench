import { RETIRED_DOC_IDS, failure } from '../contract-adapter.mjs';
import { recordDiagnostic } from '../session-diagnostics.mjs';

export const CONTRACT_OVERRIDES_STORAGE_KEY = 'meta.workbench.contract-overrides.v1';

const NUMERIC_ID_RE = /^\d+$/;
const FRIENDLY_NAME_RE = /^[A-Za-z0-9_.$]{2,160}$/;
const DOC_ID_EXPIRED_CODES = new Set([1675004, 1675012]);
const DOC_ID_EXPIRED_TEXT_RE =
  /query not found|document not found|persisted query.*not found|invalid doc_id|doc_id.*(?:expired|invalid|not found)/i;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isValidDocId(value) {
  return typeof value === 'string' && NUMERIC_ID_RE.test(value) && !RETIRED_DOC_IDS.has(value);
}

function validateDocIdField(docId, label) {
  if (typeof docId !== 'string' || !NUMERIC_ID_RE.test(docId)) {
    return failure('INVALID_INPUT', `${label} 必须为纯数字 docId`);
  }
  if (RETIRED_DOC_IDS.has(docId)) {
    return failure('INVALID_INPUT', `${label} 包含已退役的 docId，已拒绝`);
  }
  return { ok: true, data: docId };
}

function validateOverrideEntry(operation, rawEntry) {
  if (!isPlainObject(rawEntry)) {
    return failure('INVALID_INPUT', `契约覆盖项 ${operation} 必须为对象`);
  }
  const normalized = {};

  if (rawEntry.docId !== undefined) {
    const check = validateDocIdField(rawEntry.docId, `${operation}.docId`);
    if (!check.ok) return check;
    normalized.docId = check.data;
  }

  if (rawEntry.friendlyName !== undefined) {
    if (typeof rawEntry.friendlyName !== 'string' || !FRIENDLY_NAME_RE.test(rawEntry.friendlyName.trim())) {
      return failure('INVALID_INPUT', `${operation}.friendlyName 格式无效`);
    }
    normalized.friendlyName = rawEntry.friendlyName.trim();
  }

  if (rawEntry.queries !== undefined) {
    if (!isPlainObject(rawEntry.queries)) {
      return failure('INVALID_INPUT', `${operation}.queries 必须为对象`);
    }
    const queries = {};
    for (const [queryKey, queryVal] of Object.entries(rawEntry.queries)) {
      if (typeof queryKey !== 'string' || !queryKey.trim()) {
        return failure('INVALID_INPUT', `${operation}.queries 包含无效键名`);
      }
      if (typeof queryVal === 'string') {
        const check = validateDocIdField(queryVal, `${operation}.queries.${queryKey}`);
        if (!check.ok) return check;
        queries[queryKey] = { docId: check.data };
      } else if (isPlainObject(queryVal)) {
        const check = validateDocIdField(queryVal.docId, `${operation}.queries.${queryKey}.docId`);
        if (!check.ok) return check;
        const entry = { docId: check.data };
        if (queryVal.friendlyName !== undefined) {
          if (typeof queryVal.friendlyName !== 'string' || !FRIENDLY_NAME_RE.test(queryVal.friendlyName.trim())) {
            return failure('INVALID_INPUT', `${operation}.queries.${queryKey}.friendlyName 格式无效`);
          }
          entry.friendlyName = queryVal.friendlyName.trim();
        }
        queries[queryKey] = entry;
      } else {
        return failure('INVALID_INPUT', `${operation}.queries.${queryKey} 格式无效`);
      }
    }
    if (Object.keys(queries).length > 0) {
      normalized.queries = queries;
    }
  }

  if (!normalized.docId && !normalized.queries) {
    return failure('INVALID_INPUT', `契约覆盖项 ${operation} 缺少有效的 docId 或 queries`);
  }

  return { ok: true, data: normalized };
}

export function validateContractOverridesPayload(raw, { now = Date.now } = {}) {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return failure('INVALID_INPUT', '契约覆盖 JSON 解析失败');
    }
  }
  if (!isPlainObject(parsed)) {
    return failure('INVALID_INPUT', '契约覆盖配置必须为 JSON 对象');
  }
  if (parsed.version !== undefined && parsed.version !== 1) {
    return failure('INVALID_INPUT', '不支持的契约覆盖配置版本');
  }

  const rawMap = isPlainObject(parsed.overrides)
    ? parsed.overrides
    : isPlainObject(parsed.operations)
      ? parsed.operations
      : parsed;

  const overrides = {};
  for (const [operation, entry] of Object.entries(rawMap)) {
    if (operation === 'version' || operation === 'updatedAt') continue;
    if (typeof operation !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{1,63}$/.test(operation)) {
      return failure('INVALID_INPUT', `契约覆盖包含无效操作名：${String(operation)}`);
    }
    const validated = validateOverrideEntry(operation, entry);
    if (!validated.ok) return validated;
    overrides[operation] = validated.data;
  }

  const updatedAt = Number.isSafeInteger(parsed.updatedAt) && parsed.updatedAt >= 0 ? parsed.updatedAt : now();
  return {
    ok: true,
    data: {
      version: 1,
      updatedAt,
      overrides
    }
  };
}

export async function readContractOverrides({ storageArea = globalThis.chrome?.storage?.local } = {}) {
  if (!storageArea || typeof storageArea.get !== 'function') {
    return { ok: true, data: { version: 1, updatedAt: 0, overrides: {} } };
  }
  let bag;
  try {
    bag = await storageArea.get(CONTRACT_OVERRIDES_STORAGE_KEY);
  } catch {
    recordDiagnostic({
      operation: 'contractOverrides',
      stage: 'storage-read',
      channel: 'browser-session',
      mode: 'live',
      errorCode: 'CONFIG_UNAVAILABLE',
      ok: false
    });
    return failure('CONFIG_UNAVAILABLE', '无法读取本地契约覆盖配置');
  }

  const raw = bag?.[CONTRACT_OVERRIDES_STORAGE_KEY];
  if (raw === undefined || raw === null) {
    return { ok: true, data: { version: 1, updatedAt: 0, overrides: {} } };
  }
  const validated = validateContractOverridesPayload(raw, { now: () => 0 });
  if (!validated.ok) {
    recordDiagnostic({
      operation: 'contractOverrides',
      stage: 'storage-validate',
      channel: 'browser-session',
      mode: 'live',
      errorCode: 'CONFIG_UNAVAILABLE',
      ok: false
    });
    return failure('CONFIG_UNAVAILABLE', '本地契约覆盖配置损坏或包含无效条目');
  }
  return validated;
}

export async function writeContractOverrides(
  payload,
  { storageArea = globalThis.chrome?.storage?.local, now = Date.now } = {}
) {
  const validated = validateContractOverridesPayload(payload, { now });
  if (!validated.ok) return validated;
  if (!storageArea || typeof storageArea.set !== 'function') {
    return failure('CONFIG_UNAVAILABLE', '本地契约覆盖存储不可用');
  }
  try {
    await storageArea.set({ [CONTRACT_OVERRIDES_STORAGE_KEY]: validated.data });
  } catch {
    recordDiagnostic({
      operation: 'contractOverrides',
      stage: 'storage-write',
      channel: 'browser-session',
      mode: 'live',
      errorCode: 'CONFIG_UNAVAILABLE',
      ok: false
    });
    return failure('CONFIG_UNAVAILABLE', '无法写入本地契约覆盖配置');
  }
  return validated;
}

export async function importContractOverrides(
  jsonOrObject,
  { storageArea = globalThis.chrome?.storage?.local, now = Date.now } = {}
) {
  return writeContractOverrides(jsonOrObject, { storageArea, now });
}

export async function resetContractOverrides({ storageArea = globalThis.chrome?.storage?.local } = {}) {
  if (!storageArea || typeof storageArea.remove !== 'function') {
    return failure('CONFIG_UNAVAILABLE', '本地契约覆盖存储不可用');
  }
  try {
    await storageArea.remove(CONTRACT_OVERRIDES_STORAGE_KEY);
  } catch {
    recordDiagnostic({
      operation: 'contractOverrides',
      stage: 'storage-reset',
      channel: 'browser-session',
      mode: 'live',
      errorCode: 'CONFIG_UNAVAILABLE',
      ok: false
    });
    return failure('CONFIG_UNAVAILABLE', '无法重置本地契约覆盖配置');
  }
  return { ok: true, data: { version: 1, updatedAt: 0, overrides: {} } };
}

export function isDocIdExpiredError(errOrResult) {
  if (!errOrResult || typeof errOrResult !== 'object') return false;
  if (errOrResult.docIdExpired === true) return true;
  const code = errOrResult.diagnostic?.code ?? errOrResult.code ?? errOrResult.error_code;
  if (Number.isSafeInteger(code) && DOC_ID_EXPIRED_CODES.has(code)) return true;
  const textCandidates = [
    errOrResult.rawMessage,
    errOrResult.message,
    errOrResult.description,
    errOrResult.summary
  ].filter(v => typeof v === 'string' && v.trim());
  return textCandidates.some(text => DOC_ID_EXPIRED_TEXT_RE.test(text));
}

export function extractDocIdFromBundle(bundleText, friendlyName) {
  if (typeof bundleText !== 'string' || !bundleText) {
    return failure('CONTRACT_UNCONFIGURED', '静态脚本文本为空');
  }
  if (typeof friendlyName !== 'string' || !FRIENDLY_NAME_RE.test(friendlyName)) {
    return failure('INVALID_INPUT', 'friendlyName 格式无效');
  }

  const escaped = escapeRegExp(friendlyName);
  const candidates = new Set();

  // Pattern 1: __d("<friendlyName>_facebookRelayOperation", [], (function(...){ e.exports="<docId>" }))
  const relayModuleRe = new RegExp(
    `__d\\(\\s*["']${escaped}_facebookRelayOperation["']\\s*,[^;]*?\\be\\.exports\\s*=\\s*["'](\\d{6,})["']`,
    'g'
  );
  let match;
  while ((match = relayModuleRe.exec(bundleText)) !== null) {
    if (!match[0].includes('__d(', 4)) {
      candidates.add(match[1]);
    }
  }

  // Pattern 2: Relay params block { id: "<docId>", ..., name: "<friendlyName>" } or { name: "<friendlyName>", ..., id: "<docId>" }
  if (candidates.size === 0) {
    const idBeforeNameRe = new RegExp(
      `\\bid\\s*:\\s*["'](\\d{6,})["'][^}{]{0,240}?\\b(?:name|friendlyName)\\s*:\\s*["']${escaped}["']`,
      'g'
    );
    while ((match = idBeforeNameRe.exec(bundleText)) !== null) {
      candidates.add(match[1]);
    }
    const nameBeforeIdRe = new RegExp(
      `\\b(?:name|friendlyName)\\s*:\\s*["']${escaped}["'][^}{]{0,240}?\\bid\\s*:\\s*["'](\\d{6,})["']`,
      'g'
    );
    while ((match = nameBeforeIdRe.exec(bundleText)) !== null) {
      candidates.add(match[1]);
    }
  }

  const valid = [...candidates].filter(id => isValidDocId(id));
  if (valid.length === 1) {
    return { ok: true, data: { docId: valid[0], friendlyName } };
  }
  if (valid.length > 1) {
    return failure('CONTRACT_UNCONFIGURED', '静态脚本中存在多个冲突的契约编号');
  }
  return failure('CONTRACT_UNCONFIGURED', '未在静态脚本中找到可用的契约编号');
}

export async function fetchStaticBundleText(bundleUrl, { fetchImpl = globalThis.fetch, signal } = {}) {
  let url;
  try {
    url = new URL(String(bundleUrl));
  } catch {
    return failure('INVALID_INPUT', '静态脚本 URL 无效');
  }
  if (url.protocol !== 'https:') {
    return failure('INVALID_INPUT', '仅允许通过 HTTPS 拉取静态脚本');
  }
  if (typeof fetchImpl !== 'function') {
    return failure('READ_FAILED', '当前环境缺少 fetch 实现');
  }
  let response;
  try {
    response = await fetchImpl(url.toString(), {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal
    });
  } catch {
    return failure('READ_FAILED', '拉取静态脚本失败');
  }
  if (!response?.ok) {
    return failure('READ_FAILED', '静态脚本响应异常');
  }
  try {
    const text = await response.text();
    return { ok: true, data: text };
  } catch {
    return failure('READ_FAILED', '读取静态脚本文本失败');
  }
}

export async function healDocIdFromBundles({
  operation,
  friendlyName,
  queryKey,
  bundleUrls = [],
  storageArea = globalThis.chrome?.storage?.local,
  fetchImpl = globalThis.fetch,
  signal,
  now = Date.now
} = {}) {
  if (typeof operation !== 'string' || !operation.trim()) {
    return failure('INVALID_INPUT', '缺少需要自愈的操作名');
  }
  if (typeof friendlyName !== 'string' || !FRIENDLY_NAME_RE.test(friendlyName)) {
    return failure('INVALID_INPUT', '缺少有效的 friendlyName');
  }
  if (!Array.isArray(bundleUrls) || bundleUrls.length === 0) {
    return failure('CONTRACT_UNCONFIGURED', '未提供可用于自愈的静态脚本地址');
  }

  let resolvedDocId = null;
  for (const url of bundleUrls) {
    if (signal?.aborted) {
      return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    }
    const bundleRes = await fetchStaticBundleText(url, { fetchImpl, signal });
    if (!bundleRes.ok) continue;
    const extracted = extractDocIdFromBundle(bundleRes.data, friendlyName);
    if (extracted.ok) {
      resolvedDocId = extracted.data.docId;
      break;
    }
  }

  if (!resolvedDocId) {
    recordDiagnostic({
      operation,
      stage: 'docid-self-heal',
      channel: 'browser-session',
      mode: 'live',
      errorCode: 'CONTRACT_UNCONFIGURED',
      ok: false
    });
    return failure('CONTRACT_UNCONFIGURED', '未能从静态脚本中解析出有效的契约编号');
  }

  const currentRes = await readContractOverrides({ storageArea });
  if (!currentRes.ok) return currentRes;

  const nextOverrides = { ...currentRes.data.overrides };
  const prevOp = isPlainObject(nextOverrides[operation]) ? nextOverrides[operation] : {};
  if (queryKey) {
    nextOverrides[operation] = {
      ...prevOp,
      queries: {
        ...(isPlainObject(prevOp.queries) ? prevOp.queries : {}),
        [queryKey]: { docId: resolvedDocId, friendlyName }
      }
    };
  } else {
    nextOverrides[operation] = {
      ...prevOp,
      docId: resolvedDocId,
      friendlyName
    };
  }

  const writeRes = await writeContractOverrides(
    { version: 1, overrides: nextOverrides },
    { storageArea, now }
  );
  if (!writeRes.ok) return writeRes;

  recordDiagnostic({
    operation,
    stage: 'docid-self-heal',
    channel: 'browser-session',
    mode: 'live',
    ok: true
  });

  return {
    ok: true,
    data: {
      operation,
      friendlyName,
      ...(queryKey ? { queryKey } : {}),
      docId: resolvedDocId,
      overrides: writeRes.data
    }
  };
}

export async function executeWithDocIdSelfHeal({
  operation,
  friendlyName,
  queryKey,
  bundleUrls = [],
  storageArea = globalThis.chrome?.storage?.local,
  fetchImpl = globalThis.fetch,
  signal,
  now = Date.now,
  onHealed,
  executeAttempt
} = {}) {
  const first = await executeAttempt();
  if (first?.ok || !isDocIdExpiredError(first) || signal?.aborted) {
    return first;
  }
  if (!Array.isArray(bundleUrls) || bundleUrls.length === 0) {
    return first;
  }

  const healed = await healDocIdFromBundles({
    operation,
    friendlyName,
    queryKey,
    bundleUrls,
    storageArea,
    fetchImpl,
    signal,
    now
  });
  if (!healed.ok) {
    return healed.code === 'CONFIG_UNAVAILABLE' ? healed : first;
  }

  await onHealed?.(healed.data);
  if (signal?.aborted) {
    return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
  }
  return executeAttempt(healed.data.docId);
}
