import { failure } from '../contract-adapter.mjs';
import { recordDiagnostic } from '../session-diagnostics.mjs';
import { detectAuthPageIssue } from '../session-provider.mjs';

export const ADS_GRAPH_ORIGIN = 'https://adsmanager-graph.facebook.com';
export const BIZ_GRAPHQL_URL = 'https://business.facebook.com/api/graphql/';
export const SECURITY_REAUTH_CODE = 2136001;
export const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);
export const GLOBAL_STOP_CODES = new Set([
  'AUTH_MISSING',
  'AUTH_EXPIRED',
  'IDENTITY_UNVERIFIED',
  'LOGIN_REQUIRED',
  'SECURITY_CHALLENGE',
  'RATE_LIMITED'
]);
export const DIAGNOSTIC_META_CODES = new Set([
  1, 2, 3, 10, 100, 104, 190, 200, 803, 2500, 2635,
  SECURITY_REAUTH_CODE,
  ...RATE_LIMIT_CODES
]);

export { detectAuthPageIssue };

export function isNumericId(value) {
  return typeof value === 'string' && /^\d+$/.test(value);
}

/**
 * Confirm that a GraphQL 2136001 response returned no applied business payload
 * (data is absent, null, empty object {}, or every top-level field is null/undefined).
 */
export function isServerConfirmedNotApplied(body) {
  if (!isPlainObject(body)) return false;
  if (body.data == null) return true;
  if (!isPlainObject(body.data)) return false;
  return Object.values(body.data).every(val => val === null || val === undefined);
}

const FORBIDDEN_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeMergeValue(value) {
  if (Array.isArray(value)) {
    return value.map(sanitizeMergeValue);
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
    out[key] = sanitizeMergeValue(value[key]);
  }
  return out;
}

function deepMergePlainObjects(target, source) {
  for (const key of Object.keys(source)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
    const srcVal = source[key];
    const tgtVal = target[key];
    if (isPlainObject(tgtVal) && isPlainObject(srcVal)) {
      deepMergePlainObjects(tgtVal, srcVal);
    } else {
      target[key] = sanitizeMergeValue(srcVal);
    }
  }
  return target;
}

function isValidPathSegment(segment) {
  if (typeof segment === 'string') {
    return segment.length > 0 && !FORBIDDEN_MERGE_KEYS.has(segment);
  }
  if (Number.isSafeInteger(segment) && segment >= 0) {
    return true;
  }
  return false;
}

function mergeDeferredChunk(rootData, pathSegments, chunkData) {
  for (const segment of pathSegments) {
    if (!isValidPathSegment(segment)) {
      throw new SyntaxError(`Forbidden or invalid @defer path segment: ${String(segment)}`);
    }
  }
  if (pathSegments.length === 0) {
    if (isPlainObject(rootData) && isPlainObject(chunkData)) {
      deepMergePlainObjects(rootData, chunkData);
    }
    return;
  }

  let cursor = rootData;
  for (let i = 0; i < pathSegments.length - 1; i += 1) {
    const seg = pathSegments[i];
    if (Array.isArray(cursor)) {
      if (!Number.isSafeInteger(seg) || seg < 0 || seg >= cursor.length) return;
      cursor = cursor[seg];
    } else if (isPlainObject(cursor)) {
      if (!Object.hasOwn(cursor, seg) || cursor[seg] == null) {
        cursor[seg] = typeof pathSegments[i + 1] === 'number' ? [] : {};
      }
      cursor = cursor[seg];
    } else {
      return;
    }
  }

  const lastSeg = pathSegments[pathSegments.length - 1];
  if (Array.isArray(cursor)) {
    if (!Number.isSafeInteger(lastSeg) || lastSeg < 0 || lastSeg >= cursor.length) return;
    if (isPlainObject(cursor[lastSeg]) && isPlainObject(chunkData)) {
      deepMergePlainObjects(cursor[lastSeg], chunkData);
    } else {
      cursor[lastSeg] = sanitizeMergeValue(chunkData);
    }
  } else if (isPlainObject(cursor)) {
    if (isPlainObject(cursor[lastSeg]) && isPlainObject(chunkData)) {
      deepMergePlainObjects(cursor[lastSeg], chunkData);
    } else {
      cursor[lastSeg] = sanitizeMergeValue(chunkData);
    }
  }
}

export function parseJsonBody(text) {
  if (typeof text !== 'string') {
    throw new SyntaxError('Response body is not a string');
  }
  const cleaned = text.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;\s*/, '');
  try {
    return JSON.parse(cleaned);
  } catch (firstError) {
    const lines = cleaned
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
    if (lines.length <= 1) {
      throw firstError;
    }

    const chunks = lines.map(line => JSON.parse(line));
    if (!chunks.every(isPlainObject)) {
      throw firstError;
    }

    const root = chunks[0];
    const aggregatedErrors = Array.isArray(root.errors) ? [...root.errors] : [];

    for (let i = 1; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      if (Array.isArray(chunk.errors) && chunk.errors.length > 0) {
        aggregatedErrors.push(...chunk.errors);
      }
      if (chunk.data !== undefined && isPlainObject(root.data)) {
        const pathSegments = Array.isArray(chunk.path) ? chunk.path : [];
        mergeDeferredChunk(root.data, pathSegments, chunk.data);
      }
      if (isPlainObject(chunk.extensions)) {
        root.extensions = isPlainObject(root.extensions)
          ? deepMergePlainObjects({ ...root.extensions }, chunk.extensions)
          : sanitizeMergeValue(chunk.extensions);
      }
    }

    if (aggregatedErrors.length > 0) {
      root.errors = aggregatedErrors;
    }
    return root;
  }
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function createCursorChecker(seenCursors) {
  if (seenCursors && typeof seenCursors.has === 'function') {
    return cursor => seenCursors.has(cursor);
  }
  if (Array.isArray(seenCursors)) {
    const set = new Set(seenCursors);
    return cursor => set.has(cursor);
  }
  return () => false;
}

/**
 * Strictly normalize pagination metadata across Graph REST and BizKit GraphQL responses.
 * Corrupt, missing, contradictory, or repeated cursor metadata yields has_next_page: undefined.
 */
export function normalizePageInfo(
  container,
  { expectedOrigin = ADS_GRAPH_ORIGIN, edgePath, businessId, seenCursors, requirePageInfo = false } = {}
) {
  if (!isPlainObject(container)) {
    return { has_next_page: undefined, end_cursor: null };
  }
  const isCursorSeen = createCursorChecker(seenCursors);

  if (edgePath && container.paging && Object.hasOwn(container.paging, 'next')) {
    const next = URL.parse(container.paging.next);
    const after = container.paging.cursors?.after;
    const businesses = next?.searchParams.getAll('business') ?? [];
    if (
      !next ||
      next.origin !== expectedOrigin ||
      next.pathname !== edgePath ||
      (businesses.length > 0 && (businesses.length !== 1 || businesses[0] !== businessId)) ||
      typeof after !== 'string' ||
      !after.trim() ||
      next.searchParams.getAll('after').length !== 1 ||
      next.searchParams.get('after') !== after ||
      (Object.hasOwn(container, 'page_info') &&
        (container.page_info?.has_next_page !== true || container.page_info.end_cursor !== after))
    ) {
      return { has_next_page: undefined, end_cursor: null };
    }
  }

  if (Object.hasOwn(container, 'page_info')) {
    const info = container.page_info;
    const cursor = typeof info?.end_cursor === 'string' && info.end_cursor.trim()
      ? info.end_cursor
      : null;
    if (!isPlainObject(info) || typeof info.has_next_page !== 'boolean') {
      return { has_next_page: undefined, end_cursor: cursor };
    }
    if (Object.hasOwn(container, 'paging')) {
      const paging = container.paging;
      if (!isPlainObject(paging)) {
        return { has_next_page: undefined, end_cursor: cursor };
      }
      if (info.has_next_page === false && Object.hasOwn(paging, 'next')) {
        return { has_next_page: undefined, end_cursor: cursor };
      }
      if (
        info.has_next_page === true &&
        typeof paging.cursors?.after === 'string' &&
        paging.cursors.after.trim() &&
        paging.cursors.after !== cursor
      ) {
        return { has_next_page: undefined, end_cursor: cursor };
      }
    }
    if (info.has_next_page === false) {
      return { has_next_page: false, end_cursor: cursor };
    }
    if (!cursor || isCursorSeen(cursor)) {
      return { has_next_page: undefined, end_cursor: cursor };
    }
    return { has_next_page: true, end_cursor: cursor };
  }

  if (!Object.hasOwn(container, 'paging')) {
    return requirePageInfo
      ? { has_next_page: undefined, end_cursor: null }
      : { has_next_page: false, end_cursor: null };
  }

  const paging = container.paging;
  if (!isPlainObject(paging)) {
    return { has_next_page: undefined, end_cursor: null };
  }
  if (paging.cursors !== undefined && !isPlainObject(paging.cursors)) {
    return { has_next_page: undefined, end_cursor: null };
  }
  const after = typeof paging.cursors?.after === 'string' && paging.cursors.after.trim()
    ? paging.cursors.after
    : null;
  if (!Object.hasOwn(paging, 'next')) {
    return { has_next_page: false, end_cursor: after };
  }
  if (typeof paging.next !== 'string' || !paging.next) {
    return { has_next_page: undefined, end_cursor: after };
  }
  let nextUrl;
  try {
    nextUrl = new URL(paging.next);
  } catch {
    return { has_next_page: undefined, end_cursor: after };
  }
  if (
    nextUrl.origin !== expectedOrigin ||
    !after ||
    isCursorSeen(after) ||
    (nextUrl.searchParams.has('after') && nextUrl.searchParams.get('after') !== after)
  ) {
    return { has_next_page: undefined, end_cursor: after };
  }
  return { has_next_page: true, end_cursor: after };
}

export function withRetryAfter(result, response, now = Date.now) {
  const after = response?.headers?.get?.('Retry-After');
  if (after) {
    const time = /^\d+$/.test(after) ? now() + 1000 * Number(after) : Date.parse(after);
    if (Number.isFinite(time)) result.retryAt = time;
  }
  return result;
}

export function httpStop(response, onAuthFailure, now = Date.now) {
  if (response?.status === 429) {
    return withRetryAfter(failure('RATE_LIMITED', '平台限流，请暂停操作'), response, now);
  }
  if (response?.status === 401) {
    onAuthFailure?.();
    return failure('AUTH_EXPIRED', '当前 Facebook 会话授权已失效，请重新核验');
  }
  return null;
}

export function hasReauthChallenge(error) {
  if (!error || typeof error !== 'object') return false;
  const rawType =
    error.challenge_type ??
    error.description?.challenge_type ??
    error.error_data?.challenge_type ??
    error.extensions?.challenge_type;
  return typeof rawType === 'string' && rawType.trim().toLowerCase() === 'reauth';
}

export function pickPriorityMetaError(errors) {
  if (!Array.isArray(errors) || errors.length === 0) return null;
  return (
    errors.find(item => item?.code === SECURITY_REAUTH_CODE || hasReauthChallenge(item)) ??
    errors.find(item => item?.code === 190) ??
    errors.find(item => RATE_LIMIT_CODES.has(item?.code)) ??
    errors[0]
  );
}

const META_SUMMARY_MAX_LENGTH = 60;

function sanitizeMetaErrorSummary(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/#PWD_BROWSER:\S+/gi, ' ')
    .replace(/\bEAA[A-Za-z0-9_-]{10,}\b/g, ' ')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi, ' ')
    .replace(/\b(?:c_user|xs|fb_dtsg|lsd|jazoest|access_token|token|password|secret|authorization|cookie)\s*[:=]\s*[^\s,;'"`]+/gi, ' ')
    .replace(/\bhttps?:\/\/[^\s"'<>)\]}]+/gi, ' ')
    .replace(/\bwww\.[^\s"'<>)\]}]+/gi, ' ')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ' ')
    .replace(/\d{6,}/g, ' ')
    .replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;:.·\-—]+|[\s,;:.·\-—]+$/g, '')
    .trim();

  if (!cleaned || !/[A-Za-z0-9\u4e00-\u9fff]/.test(cleaned)) {
    return '';
  }
  if (cleaned.length <= META_SUMMARY_MAX_LENGTH) {
    return cleaned;
  }
  return `${cleaned.slice(0, META_SUMMARY_MAX_LENGTH - 1).trimEnd()}…`;
}

export function classifyMetaError(response, error, contract = {}, onAuthFailure) {
  const code = error?.code;
  const subcode = error?.error_subcode;
  if (code === SECURITY_REAUTH_CODE || hasReauthChallenge(error)) {
    onAuthFailure?.();
    return failure('SECURITY_CHALLENGE', '当前身份需要完成平台安全验证（2FA/重验），队列已暂停');
  }
  if (code === 190) {
    onAuthFailure?.();
    return subcode === 459
      ? failure('SECURITY_CHALLENGE', '当前身份需要完成平台安全验证')
      : failure('AUTH_EXPIRED', '当前 Facebook 会话授权已失效，请重新核验');
  }
  if (RATE_LIMIT_CODES.has(code)) {
    return withRetryAfter(failure('RATE_LIMITED', '平台限流，请暂停操作'), response);
  }
  if (Number.isSafeInteger(code)) {
    const exact = Number.isSafeInteger(subcode) ? contract?.errors?.[`${code}.${subcode}`] : null;
    const mapped = exact ?? contract?.errors?.[code];
    if (mapped?.code && mapped.message) {
      return withRetryAfter(failure(mapped.code, mapped.message), response);
    }
  }
  const isPost = contract?.method === 'POST';
  const baseMessage = isPost ? '平台拒绝了该项操作' : '平台拒绝了本次读取';
  const failureCode = isPost ? 'ITEM_FAILED' : 'READ_FAILED';
  if (Number.isSafeInteger(code)) {
    const safeSummary = sanitizeMetaErrorSummary(error?.summary) || sanitizeMetaErrorSummary(error?.description_raw);
    const detail = safeSummary ? `（code ${code}：${safeSummary}）` : `（code ${code}）`;
    return failure(failureCode, `${baseMessage}${detail}`);
  }
  return failure(failureCode, baseMessage);
}

const recordedFailures = new WeakSet();

export function isFailureRecorded(result) {
  return Boolean(result && typeof result === 'object' && recordedFailures.has(result));
}

export function markFailureRecorded(result) {
  if (result && typeof result === 'object') {
    recordedFailures.add(result);
  }
  return result;
}

/**
 * Normalize any handler error or structural failure into a standard Failure object
 * and emit a strict whitelist diagnostic event. Never throws.
 */
export function normalizeTransportFailure({
  operation,
  stage = 'operation-failed',
  channel = 'browser-session',
  mode = 'live',
  method = 'GET',
  error = null,
  failureResult = null,
  code,
  message,
  status,
  metaCode,
  subcode,
  retryAt,
  throttled,
  diagnostic,
  identityVerified
} = {}) {
  const candidate =
    failureResult?.ok === false && typeof failureResult.code === 'string' && typeof failureResult.message === 'string'
      ? failureResult
      : error?.failure?.ok === false && typeof error.failure.code === 'string' && typeof error.failure.message === 'string'
        ? error.failure
        : typeof code === 'string' && typeof message === 'string'
          ? failure(code, message)
          : method === 'POST'
            ? failure('RESULT_UNKNOWN', '提交结果待核验')
            : failure('READ_FAILED', '读取失败，请重新核验');

  const resolvedRetryAt = Number.isFinite(retryAt) ? retryAt : candidate.retryAt;
  const resolved = {
    ...candidate,
    ...(Number.isFinite(resolvedRetryAt) ? { retryAt: resolvedRetryAt } : {}),
    ...(diagnostic ? { diagnostic } : {})
  };

  recordDiagnostic({
    operation,
    stage,
    channel,
    mode,
    errorCode: resolved.code,
    status,
    code: metaCode,
    subcode,
    retryAt: resolvedRetryAt,
    throttled: typeof throttled === 'boolean' ? throttled : resolved.code === 'RATE_LIMITED',
    identityVerified,
    ok: false
  });
  recordedFailures.add(resolved);
  return resolved;
}

function canonicalAssetType(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  if (['PIXEL', 'EVENTS_DATASET_NEW', 'ADS_PIXEL', 'OFFSITE_SIGNAL_CONTAINER'].includes(upper)) return 'pixel';
  if (['PAGE', 'FB_PAGE'].includes(upper)) return 'page';
  if (['AD_ACCOUNT', 'ADACCOUNT'].includes(upper)) return 'adAccount';
  return null;
}

function cleanIdField(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

const isValidScopeId = value => isNumericId(value) || value === 'PERSONAL';

function extractIdentityRecord(raw) {
  if (!isPlainObject(raw)) return { invalid: true };
  const accountId = cleanIdField(raw.accountId);
  const bmId = cleanIdField(raw.bmId);
  const assetType = canonicalAssetType(raw.assetType);

  const bizCandidates = [cleanIdField(raw.businessId), cleanIdField(raw.profileId)].filter(Boolean);
  const uniqueBiz = [...new Set(bizCandidates)];
  if (uniqueBiz.length > 1) return { conflict: true };
  const businessId = uniqueBiz[0] ?? null;

  const objCandidates = [
    cleanIdField(raw.objectId),
    cleanIdField(raw.internalObjectId),
    cleanIdField(raw.pageInternalId)
  ].filter(Boolean);
  const uniqueObj = [...new Set(objCandidates)];
  if (uniqueObj.length > 1) return { conflict: true };
  const objectId = uniqueObj[0] ?? null;

  return {
    invalid: false,
    conflict: false,
    accountId: isNumericId(accountId) ? accountId : null,
    bmId: isValidScopeId(bmId) ? bmId : null,
    assetType,
    businessId: isNumericId(businessId) ? businessId : null,
    objectId: isNumericId(objectId) ? objectId : null,
    hasRawObjectId: objectId !== null,
    hasRawBusinessId: businessId !== null
  };
}

/**
 * Enforce five-way identity verification:
 * (accountId, bmId, assetType, businessId [P1 / profile_id], objectId [OBJ1 / page_internal_id]).
 * Fails closed on missing fields, mismatches, or 1-to-many / many-to-1 ambiguity.
 */
export function assertFiveWayAssetIdentity({
  expected,
  observed,
  candidates,
  operation = 'verifyAssetIdentity',
  channel = 'browser-session',
  mode = 'live'
} = {}) {
  const failIdentity = (stage, message) =>
    normalizeTransportFailure({
      operation,
      stage,
      channel,
      mode,
      code: 'READ_FAILED',
      message
    });

  const exp = extractIdentityRecord(expected);
  if (
    exp.invalid ||
    exp.conflict ||
    !exp.accountId ||
    !exp.bmId ||
    !exp.assetType ||
    !exp.businessId ||
    (exp.hasRawObjectId && !exp.objectId)
  ) {
    return failIdentity('identity-invalid-expected', '资产五项互证 · 缺少有效的账号、BM 或业务编号');
  }

  if (candidates !== undefined) {
    if (!Array.isArray(candidates) || candidates.length === 0) {
      return failIdentity('identity-missing', '资产五项互证 · 未核实到匹配的资产对象');
    }
    const parsed = [];
    for (const rawCandidate of candidates) {
      const item = extractIdentityRecord(rawCandidate);
      const rawBiz = cleanIdField(rawCandidate?.businessId) ?? cleanIdField(rawCandidate?.profileId);
      const rawObj =
        cleanIdField(rawCandidate?.objectId) ??
        cleanIdField(rawCandidate?.internalObjectId) ??
        cleanIdField(rawCandidate?.pageInternalId);
      const touchesTarget = rawBiz === exp.businessId || (exp.objectId !== null && rawObj === exp.objectId);
      if (item.invalid || item.conflict) {
        if (touchesTarget) {
          return failIdentity('identity-conflict', '资产五项互证 · 资产编号映射存在字段冲突');
        }
        continue;
      }
      if (!item.accountId || !item.bmId || !item.assetType || !item.businessId || !item.objectId) {
        if (touchesTarget) {
          return failIdentity('identity-incomplete', '资产五项互证 · 候选资产缺少五项互证所需编号');
        }
        continue;
      }
      if (item.accountId !== exp.accountId || item.bmId !== exp.bmId || item.assetType !== exp.assetType) {
        if (touchesTarget) {
          return failIdentity('identity-scope-mismatch', '资产五项互证 · 候选资产归属账号、BM 或类型不符');
        }
        continue;
      }
      parsed.push(item);
    }

    const matchedByBiz = parsed.filter(item => item.businessId === exp.businessId);
    const objectIdsForBiz = new Set(matchedByBiz.map(item => item.objectId));
    if (objectIdsForBiz.size === 0) {
      return failIdentity('identity-missing', '资产五项互证 · 未在当前身份下核实到匹配的内部对象编号');
    }
    if (objectIdsForBiz.size > 1) {
      return failIdentity('identity-ambiguous', '资产五项互证 · 同一业务编号命中多个内部对象编号，已保守阻断');
    }

    const [resolvedObjectId] = objectIdsForBiz;
    const businessIdsForObj = new Set(
      parsed.filter(item => item.objectId === resolvedObjectId).map(item => item.businessId)
    );
    if (businessIdsForObj.size > 1) {
      return failIdentity('identity-ambiguous', '资产五项互证 · 同一内部对象编号对应多个业务编号，已保守阻断');
    }
    if (exp.objectId && exp.objectId !== resolvedObjectId) {
      return failIdentity('identity-mismatch', '资产五项互证 · 业务编号与内部对象编号映射不符');
    }
    if (observed !== undefined) {
      const obs = extractIdentityRecord(observed);
      if (
        obs.invalid ||
        obs.conflict ||
        obs.accountId !== exp.accountId ||
        obs.bmId !== exp.bmId ||
        obs.assetType !== exp.assetType ||
        obs.businessId !== exp.businessId ||
        obs.objectId !== resolvedObjectId
      ) {
        return failIdentity('identity-mismatch', '资产五项互证 · 详情对象与五项身份映射不符');
      }
    }
    return {
      ok: true,
      data: {
        accountId: exp.accountId,
        bmId: exp.bmId,
        assetType: exp.assetType,
        businessId: exp.businessId,
        objectId: resolvedObjectId
      }
    };
  }

  const obs = extractIdentityRecord(observed);
  if (
    obs.invalid ||
    obs.conflict ||
    !obs.accountId ||
    !obs.bmId ||
    !obs.assetType ||
    !obs.businessId ||
    !obs.objectId
  ) {
    return failIdentity('identity-incomplete', '资产五项互证 · 详情对象缺少五项互证所需编号');
  }
  if (
    obs.accountId !== exp.accountId ||
    obs.bmId !== exp.bmId ||
    obs.assetType !== exp.assetType ||
    obs.businessId !== exp.businessId ||
    (exp.objectId && obs.objectId !== exp.objectId)
  ) {
    return failIdentity('identity-mismatch', '资产五项互证 · 账号、BM、资产类型或双编号不符');
  }
  return {
    ok: true,
    data: {
      accountId: exp.accountId,
      bmId: exp.bmId,
      assetType: exp.assetType,
      businessId: exp.businessId,
      objectId: obs.objectId
    }
  };
}
