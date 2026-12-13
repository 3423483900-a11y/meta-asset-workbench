// Pure in-memory whitelist diagnostics & sanitized summary builder.
// Zero external dependencies and zero persistent storage writes.

export const MAX_DIAGNOSTIC_EVENTS = 50;

const ALLOWED_CHANNELS = new Set(['browser-session', 'official-graph', 'fixture']);
const ALLOWED_MODES = new Set(['live', 'fixture']);
const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty'
]);

const LOADED_COUNT_KEYS = ['businesses', 'pages', 'pixels', 'adAccounts', 'pendingAgreements'];
const BATCH_COUNT_KEYS = [
  'total',
  'running',
  'paused',
  'completed',
  'abandoned',
  'pendingItems',
  'unverifiedItems',
  'failedItems'
];

const diagnosticEvents = [];

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasSensitivePattern(value) {
  return (
    /\d{8,}/.test(value) ||
    /(?:^|[_.-])EAA[A-Z0-9]/.test(value) ||
    /(?:cookie|password|passwd|pwd_browser|fb_dtsg|c_user|jazoest|bearer)/i.test(value) ||
    /[@=;:\/\s?#&]/.test(value)
  );
}

function sanitizeOperation(value) {
  if (typeof value !== 'string') return undefined;
  if (!/^[a-zA-Z][a-zA-Z0-9._-]{1,63}$/.test(value)) return undefined;
  if (value.includes('..') || value.endsWith('.')) return undefined;
  if (FORBIDDEN_KEYS.has(value) || hasSensitivePattern(value)) return undefined;
  return value;
}

function sanitizeStage(value) {
  if (typeof value !== 'string') return undefined;
  if (!/^[a-z][a-z0-9._-]{1,63}$/.test(value)) return undefined;
  if (value.includes('..') || value.endsWith('.')) return undefined;
  if (FORBIDDEN_KEYS.has(value) || hasSensitivePattern(value)) return undefined;
  return value;
}

function sanitizeErrorCode(value) {
  if (typeof value !== 'string') return undefined;
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(value)) return undefined;
  if (FORBIDDEN_KEYS.has(value) || hasSensitivePattern(value)) return undefined;
  return value;
}

function sanitizeChannel(value) {
  return typeof value === 'string' && ALLOWED_CHANNELS.has(value) ? value : undefined;
}

function sanitizeMode(value) {
  return typeof value === 'string' && ALLOWED_MODES.has(value) ? value : undefined;
}

function sanitizeBoundedInt(value, min, max) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return undefined;
  if (value < min || value > max) return undefined;
  return value;
}

function sanitizeBool(value) {
  return typeof value === 'boolean' ? value : undefined;
}

function assignIfDefined(target, key, value) {
  if (value === undefined) return false;
  target[key] = value;
  return true;
}

function sanitizeCountGroup(rawGroup, keys) {
  const source = isPlainObject(rawGroup) ? rawGroup : {};
  const result = {};
  for (const key of keys) {
    result[key] = sanitizeBoundedInt(source[key], 0, 1_000_000) ?? 0;
  }
  return result;
}

function incrementBucket(buckets, key) {
  if (typeof key !== 'string' || FORBIDDEN_KEYS.has(key)) return;
  buckets[key] = (buckets[key] ?? 0) + 1;
}

export function recordDiagnostic(event) {
  if (!isPlainObject(event)) return null;

  const sanitized = {};
  let hasValidField = false;

  hasValidField = assignIfDefined(sanitized, 'operation', sanitizeOperation(event.operation)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'stage', sanitizeStage(event.stage)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'channel', sanitizeChannel(event.channel)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'mode', sanitizeMode(event.mode)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'errorCode', sanitizeErrorCode(event.errorCode)) || hasValidField;

  hasValidField = assignIfDefined(sanitized, 'status', sanitizeBoundedInt(event.status, 0, 599)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'code', sanitizeBoundedInt(event.code, -99_999_999, 99_999_999)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'subcode', sanitizeBoundedInt(event.subcode, -99_999_999, 99_999_999)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'durationMs', sanitizeBoundedInt(event.durationMs, 0, 86_400_000)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'pageCount', sanitizeBoundedInt(event.pageCount, 0, 1_000_000)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'itemCount', sanitizeBoundedInt(event.itemCount, 0, 1_000_000)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'retryAt', sanitizeBoundedInt(event.retryAt, 0, Number.MAX_SAFE_INTEGER)) || hasValidField;

  const explicitTimestamp = sanitizeBoundedInt(event.timestamp, 0, Number.MAX_SAFE_INTEGER);
  hasValidField = assignIfDefined(sanitized, 'timestamp', explicitTimestamp) || hasValidField;

  hasValidField = assignIfDefined(sanitized, 'ok', sanitizeBool(event.ok)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'hasNextPage', sanitizeBool(event.hasNextPage)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'identityVerified', sanitizeBool(event.identityVerified)) || hasValidField;
  hasValidField = assignIfDefined(sanitized, 'throttled', sanitizeBool(event.throttled)) || hasValidField;

  if (!hasValidField) return null;

  if (sanitized.timestamp === undefined) {
    sanitized.timestamp = Date.now();
  }

  diagnosticEvents.push(sanitized);
  while (diagnosticEvents.length > MAX_DIAGNOSTIC_EVENTS) {
    diagnosticEvents.shift();
  }

  return { ...sanitized };
}

export function getDiagnosticEvents() {
  return diagnosticEvents.map(event => ({ ...event }));
}

export function clearDiagnostics() {
  diagnosticEvents.length = 0;
}

// Operation and stage names are local constants. Only numeric response metadata may accompany them.
export function logLiveWarning(operation, meta = {}) {
  const {
    stage,
    status,
    code,
    subcode,
    channel,
    mode,
    errorCode,
    throttled,
    retryAt,
    identityVerified
  } = isPlainObject(meta) ? meta : {};
  const detail = { stage };
  if (Number.isInteger(status)) detail.status = status;
  if (Number.isSafeInteger(code)) detail.code = code;
  if (Number.isSafeInteger(subcode)) detail.subcode = subcode;
  console.warn('[MetaWorkbench][Live]', operation, detail);
  recordDiagnostic({
    operation,
    stage,
    channel,
    mode,
    errorCode,
    status,
    code,
    subcode,
    throttled,
    retryAt,
    identityVerified,
    ok: false
  });
}

export function buildSanitizedDiagnosticsSummary(snapshot = {}) {
  const source = isPlainObject(snapshot) ? snapshot : {};
  const generatedAt = sanitizeBoundedInt(source.generatedAt, 0, Number.MAX_SAFE_INTEGER) ?? Date.now();

  const runtime = {
    mode: sanitizeMode(source.mode) ?? null,
    channel: sanitizeChannel(source.channel) ?? null,
    identityVerified: sanitizeBool(source.identityVerified) ?? null,
    throttled: sanitizeBool(source.throttled) ?? false,
    retryAt: sanitizeBoundedInt(source.retryAt, 0, Number.MAX_SAFE_INTEGER) ?? null,
    loadedCounts: sanitizeCountGroup(source.loadedCounts, LOADED_COUNT_KEYS),
    batchCounts: sanitizeCountGroup(source.batchCounts, BATCH_COUNT_KEYS)
  };

  let okCount = 0;
  let errorCount = 0;
  let throttledCount = 0;
  const byOperation = {};
  const byErrorCode = {};
  const byStage = {};
  const recentEvents = [];

  for (const event of diagnosticEvents) {
    if (event.ok === true) okCount += 1;
    if (event.ok === false) errorCount += 1;
    if (event.throttled === true) throttledCount += 1;
    if (event.operation) incrementBucket(byOperation, event.operation);
    if (event.errorCode) incrementBucket(byErrorCode, event.errorCode);
    if (event.stage) incrementBucket(byStage, event.stage);
    recentEvents.push({ ...event });
  }

  return {
    schemaVersion: 1,
    generatedAt,
    credentialsIncluded: false,
    runtime,
    diagnostics: {
      maxEvents: MAX_DIAGNOSTIC_EVENTS,
      totalEvents: recentEvents.length,
      okCount,
      errorCount,
      throttledCount,
      byOperation,
      byErrorCode,
      byStage,
      recentEvents
    }
  };
}
