import { RETIRED_DOC_IDS, TWO_STEP_SESSION_OPERATIONS, failure } from '../contract-adapter.mjs';
import { logLiveWarning } from '../session-diagnostics.mjs';
import { computeJazoest } from '../session-provider.mjs';
import {
  BIZ_GRAPHQL_URL,
  DIAGNOSTIC_META_CODES,
  GLOBAL_STOP_CODES,
  classifyMetaError,
  detectAuthPageIssue,
  httpStop,
  isFailureRecorded,
  isNumericId,
  markFailureRecorded,
  normalizeTransportFailure,
  parseJsonBody,
  pickPriorityMetaError
} from './session-base.mjs';

const WWW_GRAPHQL_URL = 'https://www.facebook.com/api/graphql/';
const VALID_CODE_RE = /^\d{6,8}$/;
const DEFAULT_SENSITIVE_ACTION = 'secured_action';
const TWO_STEP_REJECTED_META_CODES = new Set([1348092, 1348131, 1348029, 1348075]);

export const TWO_STEP_CODE_METHODS = Object.freeze(
  new Set(['EMAIL', 'WHATSAPP', 'SMS', 'TOTP', 'AUTHENTICATOR', 'AUTH_APP'])
);
export const TWO_STEP_SENDABLE_METHODS = Object.freeze(new Set(['EMAIL', 'WHATSAPP', 'SMS']));
export const TWO_STEP_MAX_ATTEMPTS = 3;
export const TWO_STEP_CHALLENGE_TTL_MS = 5 * 60 * 1000;

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function cleanString(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed && trimmed !== 'undefined' ? trimmed : '';
}

function parseJsonObjectSafe(raw) {
  if (isPlainObject(raw)) return raw;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractFieldsFromNode(node) {
  const obj = parseJsonObjectSafe(node);
  if (!obj) return null;
  const encryptedContext =
    cleanString(obj.encrypted_context) ||
    cleanString(obj.encryptedContext);
  if (!encryptedContext) return null;
  const sensitiveAction =
    cleanString(obj.sensitive_action) ||
    cleanString(obj.sensitiveAction) ||
    DEFAULT_SENSITIVE_ACTION;
  const challengeAccountId =
    cleanString(obj.account_id) ||
    cleanString(obj.accountId) ||
    null;
  return {
    encryptedContext,
    sensitiveAction,
    challengeAccountId: challengeAccountId && isNumericId(challengeAccountId) ? challengeAccountId : null
  };
}

/**
 * Extract `{ encryptedContext, sensitiveAction, challengeAccountId }` from a 2136001 error or response body.
 * Returns `null` if no non-empty `encrypted_context` string is present.
 */
export function extractTwoStepChallengePayload(error, body) {
  const candidates = [];
  if (error) {
    candidates.push(
      error.description,
      error.description_raw,
      error.error_data,
      error.extensions,
      error
    );
  }
  if (body) {
    candidates.push(body.description, body.error_data, body.extensions);
    if (body.error) {
      candidates.push(
        body.error.description,
        body.error.description_raw,
        body.error.error_data,
        body.error.extensions,
        body.error
      );
    }
    if (Array.isArray(body.errors)) {
      for (const item of body.errors) {
        if (!item) continue;
        candidates.push(
          item.description,
          item.description_raw,
          item.error_data,
          item.extensions,
          item
        );
      }
    }
    candidates.push(body);
  }

  for (const candidate of candidates) {
    const extracted = extractFieldsFromNode(candidate);
    if (extracted) return extracted;
  }
  return null;
}

/**
 * Pure in-memory vault for 2136001 two-step verification challenges.
 * Never persists `encryptedContext` to storage and never returns it in registration metadata.
 */
export function createTwoStepChallengeVault({
  now = Date.now,
  ttlMs = TWO_STEP_CHALLENGE_TTL_MS,
  maxAttempts = TWO_STEP_MAX_ATTEMPTS
} = {}) {
  const records = new Map();

  function wipeRecord(challengeId, record) {
    if (record) {
      record.locked = true;
      record.encryptedContext = null;
    }
    records.delete(challengeId);
  }

  function registerChallenge({
    accountId,
    revision,
    scopeId = 'PERSONAL',
    origin = 'www',
    actorId = null,
    bmId = null,
    encryptedContext,
    sensitiveAction = DEFAULT_SENSITIVE_ACTION,
    serverConfirmedNotApplied = false
  } = {}) {
    if (!isNumericId(cleanString(accountId)) || !cleanString(encryptedContext)) {
      return null;
    }
    purgeStale(Number.isSafeInteger(revision) ? revision : undefined);
    const challengeId = crypto.randomUUID();
    const createdAt = now();
    const expiresAt = createdAt + ttlMs;
    const cleanScope = cleanString(scopeId) || 'PERSONAL';
    const cleanAction = cleanString(sensitiveAction) || DEFAULT_SENSITIVE_ACTION;
    const record = {
      challengeId,
      accountId: cleanString(accountId),
      revision: Number.isSafeInteger(revision) ? revision : 0,
      scopeId: cleanScope,
      origin: origin === 'biz' ? 'biz' : 'www',
      actorId: isNumericId(cleanString(actorId)) ? cleanString(actorId) : null,
      bmId: isNumericId(cleanString(bmId)) ? cleanString(bmId) : null,
      encryptedContext: cleanString(encryptedContext),
      sensitiveAction: cleanAction,
      serverConfirmedNotApplied: Boolean(serverConfirmedNotApplied),
      attemptsUsed: 0,
      maxAttempts,
      locked: false,
      createdAt,
      expiresAt,
      cooldownsByMethod: new Map(),
      cooldownSecondsByMethod: new Map()
    };
    records.set(challengeId, record);

    return {
      challengeId,
      scopeId: cleanScope,
      sensitiveAction: cleanAction,
      expiresAt,
      serverConfirmedNotApplied: Boolean(serverConfirmedNotApplied)
    };
  }

  function getChallenge(challengeId, { accountId, revision, scopeId } = {}) {
    const cleanId = cleanString(challengeId);
    if (!cleanId) return null;
    const record = records.get(cleanId);
    if (!record) return null;
    if (record.locked || now() >= record.expiresAt) {
      wipeRecord(cleanId, record);
      return null;
    }
    if (accountId !== undefined && record.accountId !== cleanString(accountId)) {
      return null;
    }
    if (revision !== undefined && record.revision !== revision) {
      return null;
    }
    if (scopeId !== undefined && record.scopeId !== cleanString(scopeId)) {
      return null;
    }
    return record;
  }

  function purgeForAccount(accountId) {
    const cleanAccount = cleanString(accountId);
    if (!cleanAccount) return 0;
    let removed = 0;
    for (const [id, record] of [...records.entries()]) {
      if (record.accountId === cleanAccount) {
        wipeRecord(id, record);
        removed += 1;
      }
    }
    return removed;
  }

  function purgeStale(currentRevision) {
    const currentNow = now();
    let removed = 0;
    for (const [id, record] of [...records.entries()]) {
      const expired = currentNow >= record.expiresAt;
      const revMismatch = Number.isSafeInteger(currentRevision) && record.revision !== currentRevision;
      if (record.locked || expired || revMismatch) {
        wipeRecord(id, record);
        removed += 1;
      }
    }
    return removed;
  }

  function recordFailedAttempt(challengeId) {
    const cleanId = cleanString(challengeId);
    const record = cleanId ? records.get(cleanId) : null;
    if (!record) {
      return {
        attemptsUsed: maxAttempts,
        maxAttempts,
        remainingAttempts: 0,
        locked: true
      };
    }
    record.attemptsUsed += 1;
    const attemptsUsed = record.attemptsUsed;
    const locked = attemptsUsed >= record.maxAttempts;
    const remainingAttempts = Math.max(0, record.maxAttempts - attemptsUsed);
    if (locked) {
      wipeRecord(cleanId, record);
    }
    return {
      attemptsUsed,
      maxAttempts: record.maxAttempts,
      remainingAttempts,
      locked
    };
  }

  function consumeChallenge(challengeId) {
    const cleanId = cleanString(challengeId);
    if (!cleanId) return false;
    const record = records.get(cleanId);
    if (!record) return false;
    wipeRecord(cleanId, record);
    return true;
  }

  return {
    registerChallenge,
    getChallenge,
    purgeForAccount,
    purgeStale,
    recordFailedAttempt,
    consumeChallenge
  };
}

function normalizeMethodMeta(methodName) {
  const upper = cleanString(methodName).toUpperCase();
  const supported = TWO_STEP_CODE_METHODS.has(upper);
  const requiresSendCode = TWO_STEP_SENDABLE_METHODS.has(upper);
  return { upper, supported, requiresSendCode };
}

function normalizeSubheading(raw) {
  if (Array.isArray(raw)) {
    return raw.map(v => cleanString(String(v ?? ''))).filter(Boolean);
  }
  const single = cleanString(raw);
  return single ? [single] : [];
}

function normalizeRateLimits(rateLimitsRaw, record, currentNow) {
  const cooldownsByMethod = {};
  if (Array.isArray(rateLimitsRaw)) {
    for (const entry of rateLimitsRaw) {
      const key = cleanString(entry?.challenge).toUpperCase();
      if (!key) continue;
      const seconds = Number.isSafeInteger(entry?.cooldown_seconds) && entry.cooldown_seconds >= 0
        ? entry.cooldown_seconds
        : 0;
      cooldownsByMethod[key] = seconds;
      record?.cooldownSecondsByMethod?.set(key, seconds);
    }
  }
  if (record?.cooldownSecondsByMethod) {
    for (const [key, seconds] of record.cooldownSecondsByMethod.entries()) {
      if (!Object.hasOwn(cooldownsByMethod, key)) {
        cooldownsByMethod[key] = seconds;
      }
    }
  }
  if (record?.cooldownsByMethod) {
    for (const [key, until] of record.cooldownsByMethod.entries()) {
      if (until > currentNow) {
        const remaining = Math.max(1, Math.ceil((until - currentNow) / 1000));
        cooldownsByMethod[key] = Math.max(cooldownsByMethod[key] ?? 0, remaining);
      }
    }
  }
  return cooldownsByMethod;
}

function normalizeMethodSummary(rawMethod, cooldownSeconds = 0) {
  const { upper, supported, requiresSendCode } = normalizeMethodMeta(rawMethod?.method);
  if (!upper) return null;
  const screen = isPlainObject(rawMethod?.method_screen_content) ? rawMethod.method_screen_content : {};
  const picker = isPlainObject(rawMethod?.method_picker_content) ? rawMethod.method_picker_content : {};
  return {
    method: upper,
    maskedContactPoint: cleanString(rawMethod?.method_representation) || null,
    heading: cleanString(screen.heading),
    subheading: normalizeSubheading(screen.subheading),
    pickerHeading: cleanString(picker.heading),
    pickerSubheading: cleanString(picker.subheading),
    supported,
    requiresSendCode,
    isDisabled: rawMethod?.is_disabled === true,
    disabledReason: cleanString(rawMethod?.disabled_reason) || null,
    cooldownSeconds
  };
}

/**
 * Create the unified GraphQL transport for the 4 controlled 2136001 two-step verification operations.
 * Routes automatically to `www.facebook.com` or `business.facebook.com` based on the Vault record origin.
 */
export function createTwoStepVerificationTransport({
  sessionProvider,
  challengeVault,
  fetchImpl = globalThis.fetch,
  now = Date.now
} = {}) {
  if (!sessionProvider) throw new Error('sessionProvider is required');
  if (!challengeVault) throw new Error('challengeVault is required');

  let reqSeq = 0;
  const revision = () => sessionProvider.getSessionRevision?.() ?? 0;

  async function resolveActorForOrigin(record, accountId) {
    if (record.origin === 'biz') {
      return accountId;
    }
    if (isNumericId(record.actorId)) {
      return record.actorId;
    }
    if (typeof sessionProvider.getActiveProfileId === 'function') {
      try {
        const activeId = await sessionProvider.getActiveProfileId();
        if (isNumericId(activeId)) return activeId;
      } catch {
        // Fall back to personal accountId.
      }
    }
    return accountId;
  }

  async function parseGraphqlResponse(response, contract, operation, onAuthFailure) {
    function report(stage, issue, error) {
      const diagnostic = { operation, stage, status: response?.status ?? 0 };
      const code = error?.code;
      const subcode = error?.error_subcode;
      if (
        Number.isSafeInteger(code) &&
        (DIAGNOSTIC_META_CODES.has(code) || TWO_STEP_REJECTED_META_CODES.has(code) || contract?.errors?.[code])
      ) {
        diagnostic.code = code;
        if (code === 190 && subcode === 459) {
          diagnostic.subcode = subcode;
        }
      }
      logLiveWarning(operation, {
        ...diagnostic,
        channel: 'browser-session',
        mode: 'live',
        errorCode: issue.code,
        throttled: issue.code === 'RATE_LIMITED',
        ...(Number.isFinite(issue.retryAt) ? { retryAt: issue.retryAt } : {})
      });
      return markFailureRecorded({
        ...issue,
        diagnostic,
        message: issue.message
      });
    }

    const stop = httpStop(response, onAuthFailure, now);
    if (stop) return report('http', stop);

    let text;
    try {
      text = await response.text();
    } catch {
      return report('invalid-response', failure('READ_FAILED', '读取安全验证响应失败'));
    }

    let body;
    try {
      body = parseJsonBody(text);
    } catch {
      const authPageIssue = detectAuthPageIssue(response, text);
      if (authPageIssue) {
        if (authPageIssue.code !== 'RATE_LIMITED') onAuthFailure?.();
        return report('auth-page', authPageIssue);
      }
      return report('invalid-response', failure('READ_FAILED', '解析安全验证响应失败'));
    }

    const rawErrors = [
      body?.error,
      ...(Array.isArray(body?.errors) ? body.errors : []),
      ...(Array.isArray(body?.data?.errors) ? body.data.errors : [])
    ]
      .filter(err => err !== undefined && err !== null && err !== false && err !== 0 && err !== '')
      .map(err => {
        if (typeof err === 'number' && Number.isSafeInteger(err)) return { code: err };
        if (err && typeof err === 'object' && err.code === undefined && err.error_code !== undefined) {
          return { ...err, code: err.error_code };
        }
        return err;
      });

    const priorityError = pickPriorityMetaError(rawErrors);
    if (priorityError) {
      const classified = classifyMetaError(response, priorityError, contract, onAuthFailure);
      return report('response', classified, priorityError);
    }
    if (!response.ok) {
      return report('http', failure('READ_FAILED', '安全验证请求失败'));
    }
    if (body?.extensions?.is_final === false) {
      const isWrite = operation === 'sendTwoStepCode' || operation === 'validateTwoStepCode';
      return report(
        'non-final',
        isWrite
          ? failure('RESULT_UNKNOWN', '安全验证响应未达到终态，请重试')
          : failure('READ_FAILED', '安全验证响应分片未完整，请重试')
      );
    }
    return { ok: true, data: body };
  }

  async function verifyIdentityAndChallenge({ operation, input, context, signal, beforeSend, bound }) {
    if (signal?.aborted) {
      return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    }
    const currentUserId = await sessionProvider.getCurrentUserId();
    if (!isNumericId(currentUserId)) {
      return failure('LOGIN_REQUIRED', '未检测到当前浏览器的 Facebook 登录会话');
    }
    const currentRev = revision();
    if (
      context?.mode !== 'live' ||
      context?.accountId !== currentUserId ||
      currentUserId !== bound.accountId ||
      currentRev !== bound.revision
    ) {
      return failure('IDENTITY_UNVERIFIED', '当前账号或操作环境已变更，请重新核验');
    }
    const stop = beforeSend?.({ accountId: currentUserId, bmId: context.bmId });
    if (stop) return stop;

    const challengeId = cleanString(input?.challengeId);
    if (!challengeId) {
      return failure('INVALID_INPUT', '缺少有效的安全验证挑战标识');
    }
    const record = challengeVault.getChallenge(challengeId, {
      accountId: currentUserId,
      revision: currentRev
    });
    if (!record || !record.encryptedContext) {
      return failure('CHALLENGE_EXPIRED', '安全验证会话已过期或已锁定，请前往 Meta 原生页面完成验证');
    }
    return { ok: true, accountId: currentUserId, revision: currentRev, record };
  }

  async function callChallengeGraphql({
    operation,
    record,
    accountId,
    contract,
    variables,
    signal,
    beforeSend,
    onAuthFailure,
    bound
  }) {
    const cleanName = cleanString(contract?.graphql?.friendlyName);
    const cleanDoc = cleanString(contract?.graphql?.docId);
    if (!cleanName || !isNumericId(cleanDoc) || RETIRED_DOC_IDS.has(cleanDoc)) {
      return failure('CONTRACT_UNCONFIGURED', '缺少有效的安全验证 GraphQL 契约配置');
    }

    const dtsgRes = typeof sessionProvider.getDtsgTokens === 'function'
      ? await sessionProvider.getDtsgTokens({
          ...(record.origin === 'biz' && isNumericId(record.bmId) ? { bmId: record.bmId } : {}),
          signal
        })
      : await sessionProvider.getWebSession({ signal });
    if (!dtsgRes.ok) {
      return dtsgRes.code === 'AUTH_MISSING'
        ? failure('AUTH_EXPIRED', '缺少 fb_dtsg 或 lsd 会话校验参数，请刷新 Facebook 登录态')
        : dtsgRes;
    }

    const validDtsg = cleanString(dtsgRes.data?.fbDtsg);
    const validLsd = cleanString(dtsgRes.data?.lsd);
    if (!validDtsg || !validLsd) {
      return failure('AUTH_EXPIRED', '缺少 fb_dtsg 或 lsd 会话校验参数，请刷新 Facebook 登录态');
    }

    if (signal?.aborted) {
      return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    }
    const currentUserId = await sessionProvider.getCurrentUserId();
    if (!isNumericId(currentUserId)) {
      return failure('LOGIN_REQUIRED', '未检测到当前浏览器的 Facebook 登录会话');
    }
    if (currentUserId !== bound.accountId || revision() !== bound.revision) {
      return failure('IDENTITY_UNVERIFIED', '当前账号或操作环境已变更，请重新核验');
    }
    const stop = beforeSend?.({ accountId: currentUserId, bmId: record.bmId ?? 'PERSONAL' });
    if (stop) return stop;

    const actorAv = await resolveActorForOrigin(record, accountId);
    const targetUrl = record.origin === 'biz' ? BIZ_GRAPHQL_URL : WWW_GRAPHQL_URL;
    const body = new URLSearchParams();
    body.set('av', actorAv);
    body.set('__user', actorAv);
    body.set('__a', '1');
    body.set('__req', (++reqSeq).toString(36));
    body.set('__comet_req', record.origin === 'biz' ? '11' : '15');
    body.set('server_timestamps', 'true');
    if (record.origin === 'biz' && isNumericId(record.bmId)) {
      body.set('__bid', record.bmId);
    }
    if (cleanString(dtsgRes.data?.hs)) body.set('__hs', cleanString(dtsgRes.data.hs));
    if (cleanString(dtsgRes.data?.rev)) body.set('__rev', cleanString(dtsgRes.data.rev));
    if (cleanString(dtsgRes.data?.spinR)) body.set('__spin_r', cleanString(dtsgRes.data.spinR));
    if (cleanString(dtsgRes.data?.spinB)) body.set('__spin_b', cleanString(dtsgRes.data.spinB));
    if (cleanString(dtsgRes.data?.spinT)) body.set('__spin_t', cleanString(dtsgRes.data.spinT));
    body.set('fb_dtsg', validDtsg);
    body.set('lsd', validLsd);
    body.set('jazoest', computeJazoest(validDtsg));
    body.set('fb_api_caller_class', 'RelayModern');
    body.set('fb_api_req_friendly_name', cleanName);
    body.set('doc_id', cleanDoc);
    body.set('variables', JSON.stringify(variables));

    let response;
    try {
      response = await fetchImpl(targetUrl, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        redirect: 'error',
        signal,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'X-FB-LSD': validLsd,
          'X-FB-Friendly-Name': cleanName
        },
        body
      });
    } catch (error) {
      if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
      return normalizeTransportFailure({
        operation,
        stage: 'network-exception',
        method: contract?.method ?? 'POST',
        error
      });
    }
    if (signal?.aborted) {
      return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    }
    const postUserId = await sessionProvider.getCurrentUserId();
    if (signal?.aborted) {
      return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    }
    if (!isNumericId(postUserId)) {
      return failure('LOGIN_REQUIRED', '未检测到当前浏览器的 Facebook 登录会话');
    }
    if (postUserId !== bound.accountId || revision() !== bound.revision) {
      return failure('IDENTITY_UNVERIFIED', '当前账号或操作环境已变更，请重新核验');
    }
    const postStop = beforeSend?.({ accountId: postUserId, bmId: record.bmId ?? 'PERSONAL' });
    if (postStop) return postStop;
    return parseGraphqlResponse(response, contract, operation, onAuthFailure);
  }

  async function handleReadTwoStepChallenge({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const verified = await verifyIdentityAndChallenge({
      operation: 'readTwoStepChallenge',
      input,
      context,
      signal,
      beforeSend,
      bound
    });
    if (!verified.ok) return verified;

    const { record, accountId } = verified;
    const res = await callChallengeGraphql({
      operation: 'readTwoStepChallenge',
      record,
      accountId,
      contract,
      variables: {
        doesRequireTwoFacData: true,
        encryptedContext: record.encryptedContext,
        isLoginChallenges: false,
        isPreAuthentication: false
      },
      signal,
      beforeSend,
      onAuthFailure,
      bound
    });
    if (!res.ok) return res;

    const data = res.data?.data;
    const rawDefaultMethod = data?.xfb_two_factor_login_default_method?.method;
    const cooldownsByMethod = normalizeRateLimits(
      data?.xfb_two_step_verification_send_rate_limit_cooldown?.rate_limits,
      record,
      now()
    );
    const defaultMethodKey = cleanString(rawDefaultMethod?.method).toUpperCase();
    const defaultMethod = normalizeMethodSummary(
      rawDefaultMethod,
      cooldownsByMethod[defaultMethodKey] ?? 0
    );
    if (!defaultMethod) {
      return normalizeTransportFailure({
        operation: 'readTwoStepChallenge',
        stage: 'invalid-response',
        code: 'READ_FAILED',
        message: '未能解析安全验证默认渠道，请前往 Meta 原生页面完成验证'
      });
    }

    return {
      ok: true,
      data: {
        challengeId: record.challengeId,
        defaultMethod,
        canTryAnotherWay: data?.xfb_two_step_verification_can_try_another_way === true,
        cooldownsByMethod,
        remainingAttempts: Math.max(0, record.maxAttempts - record.attemptsUsed),
        maxAttempts: record.maxAttempts,
        expiresAt: record.expiresAt
      }
    };
  }

  async function handleListTwoStepMethods({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const verified = await verifyIdentityAndChallenge({
      operation: 'listTwoStepMethods',
      input,
      context,
      signal,
      beforeSend,
      bound
    });
    if (!verified.ok) return verified;

    const { record, accountId } = verified;
    const res = await callChallengeGraphql({
      operation: 'listTwoStepMethods',
      record,
      accountId,
      contract,
      variables: {
        encryptedContext: record.encryptedContext
      },
      signal,
      beforeSend,
      onAuthFailure,
      bound
    });
    if (!res.ok) {
      if (GLOBAL_STOP_CODES.has(res.code) || res.code === 'CONTRACT_UNCONFIGURED') {
        return res;
      }
      return failure(
        'PICKER_UNAVAILABLE',
        '无法读取其他验证方式（接口可能已更新），请前往 Meta 原生页面完成验证'
      );
    }

    const data = res.data?.data;
    const rawMethods = data?.xfb_two_factor_login_methods?.methods;
    if (!Array.isArray(rawMethods)) {
      return normalizeTransportFailure({
        operation: 'listTwoStepMethods',
        stage: 'invalid-response',
        code: 'PICKER_UNAVAILABLE',
        message: '无法读取其他验证方式（接口可能已更新），请前往 Meta 原生页面完成验证'
      });
    }

    const contactPointsByChallenge = new Map();
    const rawContactGroups = data?.xfb_two_step_verification_challenge_contact_points?.contact_points;
    if (Array.isArray(rawContactGroups)) {
      for (const group of rawContactGroups) {
        const challengeKey = cleanString(group?.challenge).toUpperCase();
        if (!challengeKey || !Array.isArray(group?.contact_points)) continue;
        const points = group.contact_points
          .map(pt => cleanString(pt?.contact_point))
          .filter(Boolean);
        if (points.length > 0) {
          contactPointsByChallenge.set(challengeKey, points);
        }
      }
    }

    const cooldownsByMethod = normalizeRateLimits([], record, now());
    const methods = [];
    for (const rawItem of rawMethods) {
      const upper = cleanString(rawItem?.method).toUpperCase();
      if (!upper) continue;
      const summary = normalizeMethodSummary(rawItem, cooldownsByMethod[upper] ?? 0);
      if (!summary) continue;
      const extraPoints = contactPointsByChallenge.get(upper) ?? [];
      if (!summary.maskedContactPoint && extraPoints.length > 0) {
        summary.maskedContactPoint = extraPoints[0];
      }
      summary.contactPoints = extraPoints.length > 0
        ? extraPoints
        : (summary.maskedContactPoint ? [summary.maskedContactPoint] : []);
      methods.push(summary);
    }

    return {
      ok: true,
      data: {
        challengeId: record.challengeId,
        methods,
        supportedMethods: methods.filter(m => m.supported && !m.isDisabled)
      }
    };
  }

  async function handleSendTwoStepCode({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const challengeMethod = cleanString(input?.challenge || input?.method).toUpperCase();
    if (!TWO_STEP_SENDABLE_METHODS.has(challengeMethod)) {
      return failure('INVALID_INPUT', '当前验证方式不支持发送验证码，请改选验证码渠道或前往 Meta 原生页面');
    }

    const verified = await verifyIdentityAndChallenge({
      operation: 'sendTwoStepCode',
      input,
      context,
      signal,
      beforeSend,
      bound
    });
    if (!verified.ok) return verified;

    const { record, accountId } = verified;
    const currentNow = now();
    const activeCooldownUntil = record.cooldownsByMethod.get(challengeMethod) ?? 0;
    if (activeCooldownUntil > currentNow) {
      const remainingSec = Math.max(1, Math.ceil((activeCooldownUntil - currentNow) / 1000));
      const res = failure('COOLDOWN_ACTIVE', `验证码发送冷却中，请 ${remainingSec} 秒后再试`);
      res.retryAt = activeCooldownUntil;
      return res;
    }

    const maskedContactPoint = cleanString(input?.maskedContactPoint) || null;
    const res = await callChallengeGraphql({
      operation: 'sendTwoStepCode',
      record,
      accountId,
      contract,
      variables: {
        encryptedContext: record.encryptedContext,
        challenge: challengeMethod,
        maskedContactPoint
      },
      signal,
      beforeSend,
      onAuthFailure,
      bound
    });
    if (!res.ok) return res;

    const notification = res.data?.data?.xfb_two_step_verification_send_notification;
    if (notification?.is_success !== true) {
      return normalizeTransportFailure({
        operation: 'sendTwoStepCode',
        stage: 'rejected',
        method: 'POST',
        code: 'SEND_CODE_FAILED',
        message: '发送验证码失败，请稍后重试或改用其他验证方式'
      });
    }

    const cooldownSeconds = record.cooldownSecondsByMethod.get(challengeMethod) ?? 10;
    const sentAt = now();
    const nextSendAt = cooldownSeconds > 0 ? sentAt + cooldownSeconds * 1000 : sentAt;
    if (cooldownSeconds > 0) {
      record.cooldownsByMethod.set(challengeMethod, nextSendAt);
    }

    return {
      ok: true,
      data: {
        sent: true,
        challenge: challengeMethod,
        maskedContactPoint,
        cooldownSeconds,
        nextSendAt
      }
    };
  }

  async function handleValidateTwoStepCode({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const cleanCode = typeof input?.code === 'string' ? input.code.trim() : '';
    const method = cleanString(input?.method || input?.challenge).toUpperCase();
    if (!VALID_CODE_RE.test(cleanCode)) {
      return failure('INVALID_INPUT', '请输入 6–8 位纯数字验证码');
    }
    if (!TWO_STEP_CODE_METHODS.has(method)) {
      return failure('INVALID_INPUT', '当前验证渠道不支持数字验证码校验');
    }

    const verified = await verifyIdentityAndChallenge({
      operation: 'validateTwoStepCode',
      input,
      context,
      signal,
      beforeSend,
      bound
    });
    if (!verified.ok) return verified;

    const { record, accountId } = verified;
    const maskedContactPoint = cleanString(input?.maskedContactPoint) || null;
    const res = await callChallengeGraphql({
      operation: 'validateTwoStepCode',
      record,
      accountId,
      contract,
      variables: {
        code: { sensitive_string_value: cleanCode },
        method,
        flow: 'SECURED_ACTION',
        encryptedContext: record.encryptedContext,
        maskedContactPoint,
        next_uri: null,
        shared_prefs_data: null,
        trust_this_device: null,
        logging_data: null
      },
      signal,
      beforeSend,
      onAuthFailure,
      bound
    });

    if (!res.ok) {
      if (GLOBAL_STOP_CODES.has(res.code) || res.code === 'CONTRACT_UNCONFIGURED') {
        return res;
      }
      const metaCode = res.diagnostic?.code;
      const isCodeRejected = Number.isSafeInteger(metaCode) && TWO_STEP_REJECTED_META_CODES.has(metaCode);
      if (isCodeRejected) {
        const attemptInfo = challengeVault.recordFailedAttempt(record.challengeId);
        return attemptInfo.locked
          ? {
              ok: false,
              code: 'CHALLENGE_LOCKED',
              ...attemptInfo,
              message: '验证码连续错误 3 次，已锁定本次验证，请前往 Meta 原生页面完成验证后恢复'
            }
          : {
              ok: false,
              code: 'INVALID_CODE',
              ...attemptInfo,
              message: `验证码无效，还可重试 ${attemptInfo.remainingAttempts} 次`
            };
      }
      return res;
    }

    const validatePayload = res.data?.data?.xfb_two_factor_login_validate_code;
    const isCodeValid = validatePayload?.is_code_valid;
    if (isCodeValid === true) {
      challengeVault.consumeChallenge(record.challengeId);
      return {
        ok: true,
        data: {
          isCodeValid: true,
          method,
          challengeId: record.challengeId
        }
      };
    }

    if (isCodeValid === false) {
      const attemptInfo = challengeVault.recordFailedAttempt(record.challengeId);
      const failureOut = attemptInfo.locked
        ? {
            ok: false,
            code: 'CHALLENGE_LOCKED',
            ...attemptInfo,
            message: '验证码连续错误 3 次，已锁定本次验证，请前往 Meta 原生页面完成验证后恢复'
          }
        : {
            ok: false,
            code: 'INVALID_CODE',
            ...attemptInfo,
            message: `验证码无效，还可重试 ${attemptInfo.remainingAttempts} 次`
          };
      return normalizeTransportFailure({
        operation: 'validateTwoStepCode',
        stage: attemptInfo.locked ? 'challenge-locked' : 'invalid-code',
        method: 'POST',
        failureResult: failureOut
      });
    }

    return normalizeTransportFailure({
      operation: 'validateTwoStepCode',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '验证码校验回执不明确，结果待核验，请前往 Meta 原生页面确认'
    });
  }

  return async function twoStepVerificationTransport({
    operation,
    input = {},
    context = {},
    signal,
    beforeSend,
    onAuthFailure,
    contract
  }) {
    const method = contract?.method ?? (operation === 'readTwoStepChallenge' || operation === 'listTwoStepMethods' ? 'GET' : 'POST');
    try {
      if (!TWO_STEP_SESSION_OPERATIONS.has(operation)) {
        return failure('CONTRACT_UNCONFIGURED', '契约未配置');
      }
      const bound = {
        accountId: context?.accountId ?? null,
        revision: revision()
      };
      const authFailureHandler = onAuthFailure ?? (() => sessionProvider.invalidate?.(bound.accountId));
      const args = { input, context, contract, signal, beforeSend, onAuthFailure: authFailureHandler, bound };

      let result;
      switch (operation) {
        case 'readTwoStepChallenge':
          result = await handleReadTwoStepChallenge(args);
          break;
        case 'listTwoStepMethods':
          result = await handleListTwoStepMethods(args);
          break;
        case 'sendTwoStepCode':
          result = await handleSendTwoStepCode(args);
          break;
        case 'validateTwoStepCode':
          result = await handleValidateTwoStepCode(args);
          break;
        default:
          result = failure('CONTRACT_UNCONFIGURED', '契约未配置');
      }

      if (result && result.ok === false && !isFailureRecorded(result)) {
        return normalizeTransportFailure({
          operation,
          stage: result.diagnostic?.stage ?? 'operation-failed',
          method,
          failureResult: result,
          status: result.diagnostic?.status,
          metaCode: result.diagnostic?.code,
          subcode: result.diagnostic?.subcode,
          retryAt: result.retryAt,
          diagnostic: result.diagnostic
        });
      }
      return result;
    } catch (error) {
      return normalizeTransportFailure({
        operation,
        stage: 'operation-exception',
        method,
        error
      });
    }
  };
}

function buildPresetScenario(scenario) {
  if (scenario === 'passkey-multi') {
    return {
      defaultMethod: {
        method: 'PASSKEY',
        maskedContactPoint: null,
        heading: '使用通行密钥验证',
        subheading: ['请在支持的设备上使用通行密钥。'],
        pickerHeading: '通行密钥',
        pickerSubheading: '需要前往 Meta 原生页',
        supported: false,
        requiresSendCode: false,
        isDisabled: false,
        disabledReason: null,
        cooldownSeconds: 0
      },
      canTryAnotherWay: true,
      pickerUnavailable: false,
      methods: [
        {
          method: 'PASSKEY',
          maskedContactPoint: null,
          heading: '使用通行密钥验证',
          subheading: ['请在支持的设备上使用通行密钥。'],
          pickerHeading: '通行密钥',
          pickerSubheading: '跨源不可代签',
          supported: false,
          requiresSendCode: false,
          isDisabled: false,
          disabledReason: null,
          cooldownSeconds: 0,
          contactPoints: []
        },
        {
          method: 'WHATSAPP',
          maskedContactPoint: '+1***88',
          heading: '查收 WhatsApp 消息',
          subheading: ['我们已向你的 WhatsApp 发送 6 位数验证码。'],
          pickerHeading: 'WhatsApp',
          pickerSubheading: '+1***88',
          supported: true,
          requiresSendCode: true,
          isDisabled: false,
          disabledReason: null,
          cooldownSeconds: 10,
          contactPoints: ['+1***88']
        },
        {
          method: 'SMS',
          maskedContactPoint: '+1***99',
          heading: '请查收短信',
          subheading: ['我们已向你的手机号发送 6 位数验证码。'],
          pickerHeading: '短信',
          pickerSubheading: '+1***99',
          supported: true,
          requiresSendCode: true,
          isDisabled: false,
          disabledReason: null,
          cooldownSeconds: 180,
          contactPoints: ['+1***99']
        },
        {
          method: 'EMAIL',
          maskedContactPoint: 'o***@example.com',
          heading: '查收邮箱',
          subheading: ['我们已向你的邮箱发送 6–8 位数验证码。'],
          pickerHeading: '邮箱',
          pickerSubheading: 'o***@example.com',
          supported: true,
          requiresSendCode: true,
          isDisabled: false,
          disabledReason: null,
          cooldownSeconds: 10,
          contactPoints: ['o***@example.com']
        }
      ],
      cooldownsByMethod: { PASSKEY: 0, WHATSAPP: 10, SMS: 180, EMAIL: 10 }
    };
  }
  if (scenario === 'passkey-only') {
    return {
      defaultMethod: {
        method: 'PASSKEY',
        maskedContactPoint: null,
        heading: '使用通行密钥验证',
        subheading: ['请在支持的设备上使用通行密钥。'],
        pickerHeading: '通行密钥',
        pickerSubheading: '跨源不可代签',
        supported: false,
        requiresSendCode: false,
        isDisabled: false,
        disabledReason: null,
        cooldownSeconds: 0
      },
      canTryAnotherWay: false,
      pickerUnavailable: false,
      methods: [],
      cooldownsByMethod: { PASSKEY: 0 }
    };
  }
  if (scenario === 'picker-unavailable') {
    const multi = buildPresetScenario('passkey-multi');
    return {
      ...multi,
      pickerUnavailable: true,
      methods: []
    };
  }
  return {
    defaultMethod: {
      method: 'EMAIL',
      maskedContactPoint: 'o***@example.com',
      heading: '查收邮箱',
      subheading: ['我们已向你的邮箱发送 6–8 位数验证码。'],
      pickerHeading: '邮箱',
      pickerSubheading: 'o***@example.com',
      supported: true,
      requiresSendCode: true,
      isDisabled: false,
      disabledReason: null,
      cooldownSeconds: 10
    },
    canTryAnotherWay: false,
    pickerUnavailable: false,
    methods: [
      {
        method: 'EMAIL',
        maskedContactPoint: 'o***@example.com',
        heading: '查收邮箱',
        subheading: ['我们已向你的邮箱发送 6–8 位数验证码。'],
        pickerHeading: '邮箱',
        pickerSubheading: 'o***@example.com',
        supported: true,
        requiresSendCode: true,
        isDisabled: false,
        disabledReason: null,
        cooldownSeconds: 10,
        contactPoints: ['o***@example.com']
      }
    ],
    cooldownsByMethod: { EMAIL: 10 }
  };
}

/**
 * Shared pure in-memory fixture store for two-step verification across `environment.mjs`,
 * `page-fixtures.mjs`, and `bm-fixtures.mjs`.
 */
export function createTwoStepFixtureStore({
  now = Date.now,
  ttlMs = TWO_STEP_CHALLENGE_TTL_MS,
  maxAttempts = TWO_STEP_MAX_ATTEMPTS
} = {}) {
  const entries = new Map();
  const verifiedTargets = new Set();

  function registerScenario({
    accountId = '10001',
    scopeId = 'PERSONAL',
    scenario = 'email-only',
    sensitiveAction = DEFAULT_SENSITIVE_ACTION,
    serverConfirmedNotApplied = true,
    validCode = '123456',
    targetKey = null,
    custom = null
  } = {}) {
    const preset = scenario === 'custom' && isPlainObject(custom)
      ? custom
      : buildPresetScenario(scenario);
    const challengeId = crypto.randomUUID();
    const expiresAt = now() + ttlMs;
    const record = {
      challengeId,
      accountId: cleanString(accountId),
      scopeId: cleanString(scopeId) || 'PERSONAL',
      sensitiveAction: cleanString(sensitiveAction) || DEFAULT_SENSITIVE_ACTION,
      serverConfirmedNotApplied: Boolean(serverConfirmedNotApplied),
      validCode: cleanString(validCode) || '123456',
      targetKey: cleanString(targetKey) || null,
      defaultMethod: structuredClone(preset.defaultMethod),
      canTryAnotherWay: Boolean(preset.canTryAnotherWay),
      pickerUnavailable: Boolean(preset.pickerUnavailable),
      methods: structuredClone(preset.methods ?? []),
      cooldownsByMethod: { ...(preset.cooldownsByMethod ?? {}) },
      nextSendAtByMethod: new Map(),
      attemptsUsed: 0,
      maxAttempts,
      locked: false,
      expiresAt
    };
    entries.set(challengeId, record);
    return {
      challengeId,
      scopeId: record.scopeId,
      sensitiveAction: record.sensitiveAction,
      expiresAt,
      serverConfirmedNotApplied: record.serverConfirmedNotApplied
    };
  }

  function getActive(challengeId, context) {
    const cleanId = cleanString(challengeId);
    const record = cleanId ? entries.get(cleanId) : null;
    if (!record) return null;
    if (record.locked || now() >= record.expiresAt) {
      entries.delete(cleanId);
      return null;
    }
    if (context?.accountId && record.accountId !== context.accountId) {
      return null;
    }
    return record;
  }

  function purgeForAccount(accountId) {
    const cleanAccount = cleanString(accountId);
    for (const [id, record] of [...entries.entries()]) {
      if (record.accountId === cleanAccount) {
        record.locked = true;
        entries.delete(id);
      }
    }
    const prefix = `${cleanAccount}:`;
    for (const key of [...verifiedTargets]) {
      if (key.startsWith(prefix)) verifiedTargets.delete(key);
    }
  }

  function hasVerifiedTarget(accountId, targetKey) {
    const cleanAccount = cleanString(accountId);
    const cleanTarget = cleanString(targetKey);
    if (!cleanAccount || !cleanTarget) return false;
    return verifiedTargets.has(`${cleanAccount}:${cleanTarget}`);
  }

  function reset() {
    entries.clear();
    verifiedTargets.clear();
  }

  const handlers = {
    readTwoStepChallenge(input = {}, context = {}) {
      const record = getActive(input?.challengeId, context);
      if (!record) {
        return failure('CHALLENGE_EXPIRED', '安全验证会话已过期或已锁定，请前往 Meta 原生页面完成验证');
      }
      return {
        ok: true,
        data: {
          challengeId: record.challengeId,
          defaultMethod: structuredClone(record.defaultMethod),
          canTryAnotherWay: record.canTryAnotherWay,
          cooldownsByMethod: { ...record.cooldownsByMethod },
          remainingAttempts: Math.max(0, record.maxAttempts - record.attemptsUsed),
          maxAttempts: record.maxAttempts,
          expiresAt: record.expiresAt
        }
      };
    },
    listTwoStepMethods(input = {}, context = {}) {
      const record = getActive(input?.challengeId, context);
      if (!record) {
        return failure('CHALLENGE_EXPIRED', '安全验证会话已过期或已锁定，请前往 Meta 原生页面完成验证');
      }
      if (record.pickerUnavailable) {
        return failure('PICKER_UNAVAILABLE', '无法读取其他验证方式（接口可能已更新），请前往 Meta 原生页面完成验证');
      }
      const methods = structuredClone(record.methods);
      return {
        ok: true,
        data: {
          challengeId: record.challengeId,
          methods,
          supportedMethods: methods.filter(m => m.supported && !m.isDisabled)
        }
      };
    },
    sendTwoStepCode(input = {}, context = {}) {
      const challengeMethod = cleanString(input?.challenge || input?.method).toUpperCase();
      if (!TWO_STEP_SENDABLE_METHODS.has(challengeMethod)) {
        return failure('INVALID_INPUT', '当前验证方式不支持发送验证码，请改选验证码渠道或前往 Meta 原生页面');
      }
      const record = getActive(input?.challengeId, context);
      if (!record) {
        return failure('CHALLENGE_EXPIRED', '安全验证会话已过期或已锁定，请前往 Meta 原生页面完成验证');
      }
      const currentNow = now();
      const until = record.nextSendAtByMethod.get(challengeMethod) ?? 0;
      if (until > currentNow) {
        const remainingSec = Math.max(1, Math.ceil((until - currentNow) / 1000));
        const res = failure('COOLDOWN_ACTIVE', `验证码发送冷却中，请 ${remainingSec} 秒后再试`);
        res.retryAt = until;
        return res;
      }
      const cooldownSeconds = record.cooldownsByMethod[challengeMethod] ?? 10;
      const nextSendAt = cooldownSeconds > 0 ? currentNow + cooldownSeconds * 1000 : currentNow;
      if (cooldownSeconds > 0) {
        record.nextSendAtByMethod.set(challengeMethod, nextSendAt);
      }
      return {
        ok: true,
        data: {
          sent: true,
          challenge: challengeMethod,
          maskedContactPoint: cleanString(input?.maskedContactPoint) || null,
          cooldownSeconds,
          nextSendAt
        }
      };
    },
    validateTwoStepCode(input = {}, context = {}) {
      const cleanCode = typeof input?.code === 'string' ? input.code.trim() : '';
      const method = cleanString(input?.method || input?.challenge).toUpperCase();
      if (!VALID_CODE_RE.test(cleanCode)) {
        return failure('INVALID_INPUT', '请输入 6–8 位纯数字验证码');
      }
      if (!TWO_STEP_CODE_METHODS.has(method)) {
        return failure('INVALID_INPUT', '当前验证渠道不支持数字验证码校验');
      }
      const record = getActive(input?.challengeId, context);
      if (!record) {
        return failure('CHALLENGE_EXPIRED', '安全验证会话已过期或已锁定，请前往 Meta 原生页面完成验证');
      }
      if (cleanCode === record.validCode) {
        if (record.targetKey) {
          verifiedTargets.add(`${record.accountId}:${record.targetKey}`);
        }
        entries.delete(record.challengeId);
        return {
          ok: true,
          data: {
            isCodeValid: true,
            method,
            challengeId: record.challengeId
          }
        };
      }
      record.attemptsUsed += 1;
      const attemptsUsed = record.attemptsUsed;
      const locked = attemptsUsed >= record.maxAttempts;
      const remainingAttempts = Math.max(0, record.maxAttempts - attemptsUsed);
      if (locked) {
        record.locked = true;
        entries.delete(record.challengeId);
        return {
          ok: false,
          code: 'CHALLENGE_LOCKED',
          attemptsUsed,
          maxAttempts: record.maxAttempts,
          remainingAttempts: 0,
          locked: true,
          message: '验证码连续错误 3 次，已锁定本次验证，请前往 Meta 原生页面完成验证后恢复'
        };
      }
      return {
        ok: false,
        code: 'INVALID_CODE',
        attemptsUsed,
        maxAttempts: record.maxAttempts,
        remainingAttempts,
        locked: false,
        message: `验证码无效，还可重试 ${remainingAttempts} 次`
      };
    }
  };

  return {
    registerScenario,
    getChallenge: (challengeId, context) => getActive(challengeId, context),
    hasVerifiedTarget,
    purgeForAccount,
    reset,
    handlers
  };
}
