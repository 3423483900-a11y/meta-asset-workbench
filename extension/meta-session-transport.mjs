import { failure } from './contract-adapter.mjs';
import { ensureMetaNetRules } from './net-rules.mjs';
import { publicAcknowledgment, validatePublicInput } from './public-graph.mjs';
import { logLiveWarning, recordDiagnostic } from './session-diagnostics.mjs';
import { computeJazoest } from './session-provider.mjs';
import { runWithConcurrency } from './task-scheduler.mjs';
import { createPixelAcceptTransport } from './transports/pixel-accept-transport.mjs';
import {
  ADS_GRAPH_ORIGIN,
  BIZ_GRAPHQL_URL,
  DIAGNOSTIC_META_CODES,
  GLOBAL_STOP_CODES as globalStops,
  RATE_LIMIT_CODES as rateLimitCodes,
  SECURITY_REAUTH_CODE,
  classifyMetaError,
  detectAuthPageIssue,
  hasReauthChallenge,
  httpStop,
  isFailureRecorded,
  isNumericId as numericId,
  normalizePageInfo,
  normalizeTransportFailure,
  parseJsonBody,
  pickPriorityMetaError
} from './transports/session-base.mjs';

const accountStatusReasons = new Map([
  [2, '广告账户已停用'],
  [3, '广告账户账单未结清'],
  [7, '广告账户审核中'],
  [8, '广告账户处于结算宽限期'],
  [9, '广告账户处于宽限期'],
  [100, '广告账户待关闭'],
  [101, '广告账户已关闭'],
  [201, '广告账户暂未激活'],
  [202, '广告账户存在临时限制']
]);

async function readBusinessResponse(response, contract, operation, onAuthFailure) {
  function report(stage, issue, error) {
    const diagnostic = { operation, stage, status: response.status };
    const code = error?.code;
    const subcode = error?.error_subcode;
    const pair = Number.isSafeInteger(code) && Number.isSafeInteger(subcode) && `${code}.${subcode}`;
    if (Number.isSafeInteger(code) && (DIAGNOSTIC_META_CODES.has(code) || contract.errors?.[code] || (pair && contract.errors?.[pair]))) {
      diagnostic.code = code;
      if ((code === 190 && subcode === 459) || (pair && contract.errors?.[pair])) diagnostic.subcode = subcode;
    }
    logLiveWarning(operation, {
      ...diagnostic,
      channel: 'browser-session',
      mode: 'live',
      errorCode: issue.code,
      throttled: issue.code === 'RATE_LIMITED',
      ...(Number.isFinite(issue.retryAt) ? { retryAt: issue.retryAt } : {})
    });
    return { ...issue, diagnostic, message: issue.message };
  }

  const stop = httpStop(response, onAuthFailure);
  if (stop) return report('http', stop);
  const uncertain = () => contract.method === 'POST'
    ? failure('RESULT_UNKNOWN', '提交结果待核验')
    : failure('READ_FAILED', '读取失败，请重新核验');
  let text;
  try {
    text = await response.text();
  } catch {
    return report('invalid-response', uncertain());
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
    return report('invalid-response', uncertain());
  }
  const errors = [
    body?.error,
    ...(Array.isArray(body?.errors) ? body.errors : []),
    ...(Array.isArray(body?.data?.errors) ? body.data.errors : [])
  ].filter(Boolean);
  if (errors.length === 0 && (body?.error_code === SECURITY_REAUTH_CODE || hasReauthChallenge(body))) {
    errors.push({
      code: body?.error_code ?? SECURITY_REAUTH_CODE,
      challenge_type: body?.challenge_type ?? body?.error_data?.challenge_type
    });
  }
  const error = pickPriorityMetaError(errors);
  if (error) {
    const result = report('response', classifyMetaError(response, error, contract, onAuthFailure), error);
    if (operation === 'readShareEvidence' && error.code === 100 && typeof error.message === 'string' &&
        /\b(?:nonexisting|nonexistent|unknown) field\b/i.test(error.message) && /\bpermitted_tasks\b/.test(error.message)) {
      result.unavailablePermissionField = true;
    }
    return result;
  }
  if (!response.ok) return report('http', uncertain());
  if (body?.extensions?.is_final === false && (contract?.method === 'POST' || contract?.method === 'DELETE') && operation === 'sharePixel') {
    return report('non-final', failure('RESULT_UNKNOWN', '响应未达到终态，提交结果待核验'));
  }
  return { ok: true, data: body };
}

function mapAssetType(rawType) {
  if (typeof rawType !== 'string' || !rawType.trim()) return undefined;
  const upper = rawType.trim().toUpperCase();
  if (['PIXEL', 'EVENTS_DATASET_NEW', 'ADS_PIXEL', 'OFFSITE_SIGNAL_CONTAINER'].includes(upper)) return 'pixel';
  if (['PAGE', 'FB_PAGE'].includes(upper)) return 'page';
  if (['AD_ACCOUNT', 'ADACCOUNT'].includes(upper)) return 'adAccount';
  return 'unknown';
}

function extractAgreementAssetBusinessId(row) {
  for (const key of ['business_object_ui_id', 'asset_id', 'pixel_id', 'legacy_account_id', 'account_id', 'page_id']) {
    if (numericId(row?.[key])) return row[key];
  }
  // Never fall back to generic row.id for agreement assets, as wrapper objects carry OBJ1/C1_OBJ there.
  return null;
}

function permissionsFromGrant(grant) {
  const tasks = grant?.permitted_tasks;
  if (!Array.isArray(tasks) || !tasks.every(task => typeof task === 'string')) return {};
  return { advertise: tasks.includes('ADVERTISE'), analyzeEvents: tasks.includes('ANALYZE') };
}

function toNumericBusinessId(value) {
  if (numericId(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return null;
}

function extractAdAccountBusinessId(row) {
  const candidates = [
    toNumericBusinessId(row?.account_id),
    toNumericBusinessId(row?.legacy_account_id),
    toNumericBusinessId(row?.business_object_ui_id),
    typeof row?.id === 'string' ? (/^act_(\d+)$/.exec(row.id)?.[1] ?? null) : null
  ].filter(Boolean);
  if (!candidates.length) return null;
  const unique = [...new Set(candidates)];
  return unique.length === 1 ? unique[0] : null;
}

function normalizeAgreementStatus(raw) {
  const upper = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (['PENDING', 'REQUESTED', 'WAITING'].includes(upper)) return 'pending';
  if (['APPROVE', 'APPROVED', 'ACCEPTED', 'ACTIVE'].includes(upper)) return 'accepted';
  if (['DECLINE', 'DECLINED', 'REJECT', 'REJECTED', 'CANCEL', 'CANCELLED'].includes(upper)) return 'rejected';
  return null;
}

function buildPath(parts, params) {
  const resolved = [];
  for (const part of parts) {
    let invalid = false;
    const substituted = part.replace(/\{(\w+)\}/g, (_, key) => {
      const val = params[key];
      if (!numericId(val)) {
        invalid = true;
        return '';
      }
      return val;
    });
    if (invalid) return failure('INVALID_INPUT', '业务编号无效');
    resolved.push(substituted);
  }
  return { ok: true, data: resolved };
}

function resolveScopeError(operation, input, context, currentUserId) {
  if (!numericId(currentUserId)) return failure('LOGIN_REQUIRED', '未检测到当前浏览器的 Facebook 登录会话');
  if (context?.mode !== 'live' || context?.accountId !== currentUserId || !numericId(context?.bmId)) {
    return failure('IDENTITY_UNVERIFIED', '当前账号或操作环境已变更，请重新核验');
  }
  const senderOps = new Set(['checkShareSource', 'checkShareTarget', 'readShareEvidence', 'sharePixel']);
  const receiverOps = new Set([
    'listPendingAgreements', 'listAgreementAssets', 'readAgreementStatus', 'acceptAgreement',
    'readReceiverPermissions', 'readAssignmentAccount', 'readAssignmentRelation', 'assignPixel'
  ]);
  if (senderOps.has(operation)) {
    if (context.role !== 'A' || (input?.sourceBmId !== undefined && input.sourceBmId !== context.bmId)) {
      return failure('SCOPE_DENIED', '当前账号、BM 或操作角色与分享请求不符');
    }
  } else if (receiverOps.has(operation)) {
    if (context.role !== 'B' || (input?.targetBmId !== undefined && input.targetBmId !== context.bmId)) {
      return failure('SCOPE_DENIED', '当前账号、BM 或操作角色与接收请求不符');
    }
  }
  return null;
}

function cleanBizValue(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed && trimmed !== 'undefined' ? trimmed : '';
}

export function buildBizGraphqlRequest({ friendlyName, docId, query, variables, accountId, bmId, crn, dtsg, reqSeq = '1' } = {}) {
  const cleanFriendlyName = cleanBizValue(friendlyName);
  if (!cleanFriendlyName) {
    return failure('CONTRACT_UNCONFIGURED', '缺少 GraphQL 操作标识');
  }
  if (bmId !== undefined && bmId !== null && bmId !== '' && !numericId(bmId)) {
    return failure('INVALID_INPUT', '业务编号无效');
  }
  if (!numericId(accountId)) {
    return failure('IDENTITY_UNVERIFIED', '当前账号或操作环境已变更，请重新核验');
  }
  const validDtsg = cleanBizValue(dtsg?.fbDtsg);
  const validLsd = cleanBizValue(dtsg?.lsd);
  if (!validDtsg || !validLsd) {
    return failure('AUTH_EXPIRED', '缺少 fb_dtsg 或 lsd 会话校验参数，请刷新 Facebook 登录态');
  }
  const body = new URLSearchParams();
  body.set('av', accountId);
  body.set('__user', accountId);
  body.set('__a', '1');
  body.set('__req', cleanBizValue(String(reqSeq)) || '1');
  body.set('__comet_req', '1');
  body.set('server_timestamps', 'true');
  if (numericId(bmId)) body.set('__bid', bmId);
  const cleanCrn = cleanBizValue(crn);
  if (cleanCrn) body.set('__crn', cleanCrn);
  for (const [paramName, rawValue] of [
    ['__hs', dtsg?.hs],
    ['__rev', dtsg?.rev],
    ['__spin_r', dtsg?.spinR],
    ['__spin_b', dtsg?.spinB],
    ['__spin_t', dtsg?.spinT]
  ]) {
    const clean = cleanBizValue(rawValue);
    if (clean) body.set(paramName, clean);
  }
  body.set('fb_dtsg', validDtsg);
  body.set('lsd', validLsd);
  body.set('jazoest', computeJazoest(validDtsg));
  body.set('fb_api_caller_class', 'RelayModern');
  body.set('fb_api_req_friendly_name', cleanFriendlyName);
  const cleanDocId = cleanBizValue(docId);
  if (cleanDocId) body.set('doc_id', cleanDocId);
  const cleanQuery = cleanBizValue(query);
  if (cleanQuery) body.set('q', cleanQuery);
  if (variables !== undefined) body.set('variables', JSON.stringify(variables));
  return {
    ok: true,
    data: {
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-FB-LSD': validLsd,
        'X-FB-Friendly-Name': cleanFriendlyName
      },
      body
    }
  };
}

export function createMetaSessionTransport({ sessionProvider, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  if (!sessionProvider) throw new Error('sessionProvider is required');
  // A caller can reuse its cancellation signal for parallel operations. Each
  // dispatch therefore binds its own signal to the identity it verified.
  const requestIdentities = new WeakMap();
  let verificationAttempt = 0;
  let bizReqSeq = 0;
  let verifiedIdentity = null;
  const revision = () => sessionProvider.getSessionRevision?.() ?? 0;

  const BIZ_CACHE_TTL_MS = 30_000;
  const BANNER_CONCURRENCY = 3;
  const datasetCache = new Map();
  const datasetInflight = new Map();
  const bannerCache = new Map();
  const bannerInflight = new Map();

  function clearSessionCaches() {
    datasetCache.clear();
    datasetInflight.clear();
    bannerCache.clear();
    bannerInflight.clear();
  }

  function invalidateBmCaches(bmIds) {
    const targets = (Array.isArray(bmIds) ? bmIds : [bmIds]).filter(numericId);
    if (targets.length === 0) return;
    for (const bmId of targets) {
      const dsSuffix = `:${bmId}`;
      for (const key of [...datasetCache.keys()]) {
        if (key.endsWith(dsSuffix)) datasetCache.delete(key);
      }
      for (const key of [...datasetInflight.keys()]) {
        if (key.endsWith(dsSuffix)) datasetInflight.delete(key);
      }
      const bannerToken = `:${bmId}:`;
      for (const key of [...bannerCache.keys()]) {
        if (key.includes(bannerToken)) bannerCache.delete(key);
      }
      for (const key of [...bannerInflight.keys()]) {
        if (key.includes(bannerToken)) bannerInflight.delete(key);
      }
    }
  }

  function cloneCollected(collected) {
    return {
      ...collected,
      rows: collected.rows.map(row => ({
        ...row,
        owningBusiness: { ...row.owningBusiness }
      }))
    };
  }

  async function identityError(signal) {
    const bound = requestIdentities.get(signal);
    const current = await sessionProvider.getCurrentUserId();
    if (signal.aborted || !bound || current !== bound.accountId || revision() !== bound.revision ||
        bound.attempt !== verificationAttempt) {
      return failure('IDENTITY_UNVERIFIED', '操作期间登录身份已变更，请重新核验');
    }
    return null;
  }

  async function resolveToken(contract, bmId, signal) {
    const getByKind = kind => {
      if (kind === 'EAAI') return sessionProvider.getWebSession({ signal }).then(r => r.ok ? { ok: true, data: r.data.eaai } : r);
      if (kind === 'EAAB') return sessionProvider.getEaabToken({ signal });
      if (kind === 'EAAG') return sessionProvider.getEaagToken(bmId, { signal });
      return Promise.resolve(failure('AUTH_MISSING', '缺少支持的会话令牌类型'));
    };
    const kinds = [
      contract.token,
      ...(Array.isArray(contract.fallbackTokens)
        ? contract.fallbackTokens
        : contract.fallbackToken ? [contract.fallbackToken] : [])
    ].filter(Boolean);
    let lastError = failure('AUTH_MISSING', '缺少支持的会话令牌类型');
    for (let i = 0; i < kinds.length; i++) {
      const res = await getByKind(kinds[i]);
      if (res.ok) return res;
      lastError = res;
      if (res.code !== 'AUTH_MISSING') return res;
      if (i < kinds.length - 1) {
        logLiveWarning(contract.operation || 'resolveToken', { stage: 'token-fallback' });
      }
    }
    return lastError;
  }

  async function callAdsGraph({ apiVersion, path, method = 'GET', params = {}, token, signal, contract, onAuthFailure, operation = contract.operation, edgeParentId }) {
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    const url = new URL([apiVersion, ...path].join('/'), ADS_GRAPH_ORIGIN);
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        const serialized = typeof value === 'object' ? JSON.stringify(value) : String(value);
        if (method === 'GET' && edgeParentId && (key === 'after' || key === 'business')) {
          url.searchParams.set(key, serialized);
        } else {
          body.set(key, serialized);
        }
      }
    }
    if (method === 'GET') body.set('method', 'get');
    body.set('suppress_http_code', '1');
    body.set('locale', 'en_US');
    body.set('access_token', token);
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body,
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      signal
    };
    const changed = await identityError(signal);
    if (changed) return changed;
    const stop = requestIdentities.get(signal).beforeSend();
    if (stop) return stop;
    const response = await fetchImpl(url, init);
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    const result = await readBusinessResponse(response, contract, operation, onAuthFailure);
    if (!result.ok || !edgeParentId) return result;
    // An edge body normally has no parent id. Bind it to the final response path and cursor.
    const finalUrl = URL.parse(response.url);
    const finalParentId = finalUrl?.pathname.split('/').at(-2);
    if (!finalUrl || finalUrl.origin !== url.origin || finalUrl.pathname !== url.pathname ||
        finalParentId !== edgeParentId ||
        ['after', 'business'].some(key => finalUrl.searchParams.getAll(key).length !== url.searchParams.getAll(key).length ||
          finalUrl.searchParams.get(key) !== url.searchParams.get(key)) ||
        (Object.hasOwn(result.data ?? {}, 'id') && result.data.id !== edgeParentId)) {
      return failure('READ_FAILED', '清单核验 · 当前页的所属资产、读取范围或游标无法核实');
    }
    return { ...result, edgeParentId: finalParentId };
  }

  async function callBizGraphql({ friendlyName, docId, query, variables, bmId, crn, signal, contract, onAuthFailure, operation = contract.operation }) {
    if (!cleanBizValue(friendlyName)) {
      return failure('CONTRACT_UNCONFIGURED', '缺少 GraphQL 操作标识');
    }
    if (bmId !== undefined && bmId !== null && bmId !== '' && !numericId(bmId)) {
      return failure('INVALID_INPUT', '业务编号无效');
    }
    const dtsgRes = typeof sessionProvider.getDtsgTokens === 'function'
      ? await sessionProvider.getDtsgTokens({ ...(numericId(bmId) ? { bmId } : {}), signal })
      : await sessionProvider.getWebSession({ signal });
    if (!dtsgRes.ok) {
      return dtsgRes.code === 'AUTH_MISSING'
        ? failure('AUTH_EXPIRED', '缺少 fb_dtsg 或 lsd 会话校验参数，请刷新 Facebook 登录态')
        : dtsgRes;
    }
    const built = buildBizGraphqlRequest({
      friendlyName,
      docId,
      query,
      variables,
      accountId: requestIdentities.get(signal)?.accountId,
      bmId,
      crn,
      dtsg: dtsgRes.data,
      reqSeq: (++bizReqSeq).toString(36)
    });
    if (!built.ok) return built;
    const changed = await identityError(signal);
    if (changed) return changed;
    const stop = requestIdentities.get(signal).beforeSend();
    if (stop) return stop;
    const response = await fetchImpl(BIZ_GRAPHQL_URL, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers: built.data.headers,
      body: built.data.body
    });
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    return readBusinessResponse(response, contract, operation, onAuthFailure);
  }

  async function fetchVisibleBusinesses({ apiVersion, token, signal, contract, onAuthFailure }) {
    const businesses = [];
    const seenIds = new Set();
    const seenCursors = new Set();
    let after;
    for (;;) {
      const res = await callAdsGraph({
        apiVersion,
        path: ['me', 'businesses'],
        method: 'GET',
        params: {
          fields: 'name,id,verification_status,sharing_eligibility_status,permitted_roles',
          limit: '700',
          ...(after ? { after } : {})
        },
        token,
        signal,
        contract,
        onAuthFailure,
        operation: 'fetchVisibleBusinesses'
      });
      if (!res.ok) return res;
      if (!Array.isArray(res.data?.data)) {
        return failure('BM_UNVERIFIED', '无法读取当前账号的商务管理平台列表');
      }
      for (const entry of res.data.data) {
        if (!numericId(entry?.id) || seenIds.has(entry.id)) continue;
        seenIds.add(entry.id);
        businesses.push({
          id: entry.id,
          name: typeof entry.name === 'string' ? entry.name : '',
          sharingEligibilityStatus: entry.sharing_eligibility_status ?? null,
          verificationStatus: entry.verification_status ?? null,
          permittedRoles: Array.isArray(entry.permitted_roles) ? entry.permitted_roles : []
        });
      }
      const pageInfo = normalizePageInfo(res.data, { seenCursors });
      if (pageInfo.has_next_page === undefined) {
        return normalizeTransportFailure({
          operation: 'fetchVisibleBusinesses',
          stage: 'invalid-paging',
          code: 'READ_FAILED',
          message: '读取商务管理平台列表失败 · 分页信息不完整或游标重复'
        });
      }
      if (pageInfo.has_next_page !== true) break;
      seenCursors.add(pageInfo.end_cursor);
      after = pageInfo.end_cursor;
    }
    return { ok: true, data: businesses };
  }

  async function verifyIdentity({ input, contract, signal, onAuthFailure }) {
    const {accountId} = requestIdentities.get(signal);
    const finalizeIdentity = (accountName, businesses) => {
      if (!businesses.length) {
        const err = failure('BM_UNVERIFIED', '当前 Facebook 账号未加入任何商务管理平台');
        err.account = { accountId, accountName };
        return err;
      }
      let chosen;
      if (input?.bmId !== undefined && input?.bmId !== '') {
        if (!numericId(input.bmId)) {
          const err = failure('BM_UNVERIFIED', '所选 BM 编号格式无效');
          err.account = { accountId, accountName };
          return err;
        }
        chosen = businesses.find(bm => bm.id === input.bmId);
        if (!chosen) {
          const err = failure('BM_UNVERIFIED', '当前账号无法核实所选 BM');
          err.account = { accountId, accountName };
          return err;
        }
      } else {
        chosen = businesses[0];
      }
      const role = input?.role === 'B' ? 'B' : 'A';
      return {
        ok: true,
        data: {
          accountId,
          accountName,
          bmId: chosen.id,
          bmName: chosen.name,
          role,
          businesses: businesses.map(({ id, name }) => ({ id, name }))
        }
      };
    };

    const tokenTiers = [
      ['EAAI', () => sessionProvider.getWebSession({ signal }).then(r => r.ok ? { ok: true, data: r.data.eaai } : r)],
      ['EAAB', () => sessionProvider.getEaabToken({ signal })],
      ['EAAG', () => typeof sessionProvider.getBusinessSettingsSession === 'function'
        ? sessionProvider.getBusinessSettingsSession({ signal }).then(r =>
            r.ok
              ? (r.data.eaag ? { ok: true, data: r.data.eaag } : failure('AUTH_MISSING', '未在商务设置页获取到 EAAG 令牌'))
              : r)
        : sessionProvider.getEaagToken(undefined, { signal })]
    ];

    let lastFailure = null;
    for (const [tier, acquire] of tokenTiers) {
      const tokenRes = await acquire();
      if (!tokenRes.ok) {
        lastFailure = tokenRes;
        if (tokenRes.code !== 'AUTH_MISSING') {
          logLiveWarning('verifyIdentity', { stage: 'tier-hard-stop' });
          return tokenRes;
        }
        logLiveWarning('verifyIdentity', { stage: 'tier-token-miss' });
        continue;
      }
      try {
        const me = await callAdsGraph({
          apiVersion: contract.apiVersion,
          path: ['me'],
          method: 'GET',
          params: { fields: 'id,name' },
          token: tokenRes.data,
          signal,
          contract,
          onAuthFailure,
          operation: `verifyIdentity.${tier}.me`
        });
        if (!me.ok) return me;
        if (me.data?.id !== accountId) {
          onAuthFailure();
          return failure('IDENTITY_UNVERIFIED', '当前登录会话与 Facebook 账号不符');
        }
        const accountName = typeof me.data?.name === 'string' ? me.data.name : '';
        const bmRes = await fetchVisibleBusinesses({
          apiVersion: contract.apiVersion,
          token: tokenRes.data,
          signal,
          contract,
          onAuthFailure
        });
        return bmRes.ok ? finalizeIdentity(accountName, bmRes.data) : bmRes;
      } catch {
        logLiveWarning('verifyIdentity', { stage: 'tier-exception' });
        return failure('READ_FAILED', '读取账号或 BM 信息失败');
      }
    }

    logLiveWarning('verifyIdentity', { stage: 'all-tiers-failed' });
    return lastFailure ?? failure('AUTH_EXPIRED', '无法核实当前 Facebook 账号与 BM');
  }

  async function listPixels({ input, context, contract, signal, onAuthFailure }) {
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const cursor = typeof input?.cursor === 'string' ? input.cursor : null;
    const isClient = cursor === 'client:' || Boolean(cursor?.startsWith('client:'));
    const edge = isClient ? 'client_pixels' : 'owned_pixels';
    const after = cursor && cursor !== 'client:' ? cursor.replace(/^(?:owned|client):/, '') : undefined;

    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path: [context.bmId, edge],
      method: 'GET',
      params: {
        fields: 'id,name,owner_business,permitted_tasks',
        limit: '100',
        ...(after ? { after } : {})
      },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure
    });
    if (!res.ok) return res;
    if (!Array.isArray(res.data?.data)) {
      return normalizeTransportFailure({
        operation: 'listPixels',
        stage: 'invalid-response',
        code: 'READ_FAILED',
        message: '读取像素列表失败 · 响应缺少像素清单'
      });
    }
    const items = res.data.data
      .filter(row => numericId(row?.id))
      .map(row => {
        const ownerBmId = numericId(row?.owner_business?.id) ? row.owner_business.id : '';
        const ownerBmName = typeof row?.owner_business?.name === 'string' ? row.owner_business.name.trim() : '';
        const item = {
          businessId: row.id,
          name: typeof row.name === 'string' ? row.name : '',
          assetType: 'pixel',
          pixelSourceEdge: isClient ? 'client' : 'owned',
          ...(ownerBmId ? { ownerBmId } : {}),
          ...(ownerBmName ? { ownerBmName } : {})
        };
        if (Array.isArray(row.permitted_tasks)) {
          item.permittedTasks = row.permitted_tasks
            .filter(task => typeof task === 'string' && task.trim())
            .map(task => task.trim());
        }
        return item;
      });
    const rawPage = normalizePageInfo(res.data);
    if (rawPage.has_next_page === undefined) {
      recordDiagnostic({
        operation: 'listPixels',
        stage: 'invalid-paging',
        channel: 'browser-session',
        mode: 'live',
        errorCode: 'READ_FAILED',
        itemCount: items.length,
        ok: false
      });
      return { ok: true, data: { items, page_info: { has_next_page: undefined, end_cursor: rawPage.end_cursor } } };
    }
    if (!isClient) {
      if (rawPage.has_next_page) {
        return { ok: true, data: { items, page_info: { has_next_page: true, end_cursor: 'owned:' + rawPage.end_cursor } } };
      }
      return { ok: true, data: { items, page_info: { has_next_page: true, end_cursor: 'client:' } } };
    }
    const page_info = rawPage.has_next_page
      ? { has_next_page: true, end_cursor: 'client:' + rawPage.end_cursor }
      : { has_next_page: false, end_cursor: rawPage.end_cursor };
    const data = { items, page_info };
    if (!page_info.has_next_page && context.role === 'A' && numericId(input?.businessId)) {
      data.confirmedAbsent = {
        assetType: 'pixel',
        businessId: input.businessId,
        accountId: context.accountId,
        bmId: context.bmId
      };
    }
    return { ok: true, data };
  }

  function decodeAdAccountCursor(cursor) {
    if (typeof cursor !== 'string' || !cursor) return null;
    try {
      const parsed = JSON.parse(cursor);
      if (parsed && ['owned_ad_accounts', 'client_ad_accounts'].includes(parsed.edge)) return parsed;
    } catch {
      return null;
    }
    return null;
  }

  async function listAdAccounts({ input, context, contract, signal, onAuthFailure }) {
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const mapAccounts = rows => {
      if (!Array.isArray(rows)) return [];
      const out = [];
      for (const row of rows) {
        const id = extractAdAccountBusinessId(row);
        if (!id) continue;
        out.push({
          businessId: id,
          name: typeof row?.name === 'string' ? row.name : '',
          assetType: 'adAccount'
        });
      }
      return out;
    };

    const cursorState = decodeAdAccountCursor(input?.cursor);
    if (!cursorState) {
      const res = await callAdsGraph({
        apiVersion: contract.apiVersion,
        path: [context.bmId],
        method: 'GET',
        params: {
          fields: 'owned_ad_accounts.limit(5000){account_id,name,account_status,disable_reason},client_ad_accounts.limit(5000){account_id,name,account_status,disable_reason}'
        },
        token: tokenRes.data,
        signal,
        contract,
        onAuthFailure
      });
      if (!res.ok) return res;
      const owned = res.data?.owned_ad_accounts;
      const client = res.data?.client_ad_accounts;
      if (owned !== undefined && !Array.isArray(owned?.data)) {
        return normalizeTransportFailure({
          operation: 'listAdAccounts',
          stage: 'invalid-response',
          code: 'READ_FAILED',
          message: '读取广告账户列表失败 · owned_ad_accounts 格式无效'
        });
      }
      if (client !== undefined && !Array.isArray(client?.data)) {
        return normalizeTransportFailure({
          operation: 'listAdAccounts',
          stage: 'invalid-response',
          code: 'READ_FAILED',
          message: '读取广告账户列表失败 · client_ad_accounts 格式无效'
        });
      }
      const items = [...mapAccounts(owned?.data), ...mapAccounts(client?.data)];
      const ownedPage = owned ? normalizePageInfo(owned) : { has_next_page: false, end_cursor: null };
      const clientPage = client ? normalizePageInfo(client) : { has_next_page: false, end_cursor: null };
      if (ownedPage.has_next_page === undefined || clientPage.has_next_page === undefined) {
        recordDiagnostic({
          operation: 'listAdAccounts',
          stage: 'invalid-paging',
          channel: 'browser-session',
          mode: 'live',
          errorCode: 'READ_FAILED',
          itemCount: items.length,
          ok: false
        });
        return {
          ok: true,
          data: {
            items,
            page_info: { has_next_page: undefined, end_cursor: clientPage.end_cursor ?? ownedPage.end_cursor ?? null }
          }
        };
      }
      const queue = [];
      if (ownedPage.has_next_page) queue.push({ edge: 'owned_ad_accounts', after: ownedPage.end_cursor });
      if (clientPage.has_next_page) queue.push({ edge: 'client_ad_accounts', after: clientPage.end_cursor });
      if (queue.length) {
        const [first, ...rest] = queue;
        return {
          ok: true,
          data: {
            items,
            page_info: { has_next_page: true, end_cursor: JSON.stringify({ ...first, rest }) }
          }
        };
      }
      return {
        ok: true,
        data: {
          items,
          page_info: { has_next_page: false, end_cursor: clientPage.end_cursor ?? ownedPage.end_cursor ?? null }
        }
      };
    }

    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path: [context.bmId, cursorState.edge],
      method: 'GET',
      params: {
        fields: 'account_id,name,account_status,disable_reason',
        limit: '5000',
        after: cursorState.after
      },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure
    });
    if (!res.ok) return res;
    if (!Array.isArray(res.data?.data)) {
      return normalizeTransportFailure({
        operation: 'listAdAccounts',
        stage: 'invalid-response',
        code: 'READ_FAILED',
        message: '读取广告账户列表失败 · 分页数据无效'
      });
    }
    const items = mapAccounts(res.data.data);
    const currentPage = normalizePageInfo(res.data);
    if (currentPage.has_next_page === undefined) {
      recordDiagnostic({
        operation: 'listAdAccounts',
        stage: 'invalid-paging',
        channel: 'browser-session',
        mode: 'live',
        errorCode: 'READ_FAILED',
        itemCount: items.length,
        ok: false
      });
      return {
        ok: true,
        data: {
          items,
          page_info: { has_next_page: undefined, end_cursor: currentPage.end_cursor }
        }
      };
    }
    const queue = [...(Array.isArray(cursorState.rest) ? cursorState.rest : [])];
    if (currentPage.has_next_page) {
      queue.unshift({ edge: cursorState.edge, after: currentPage.end_cursor });
    }
    if (queue.length) {
      const [first, ...rest] = queue;
      return {
        ok: true,
        data: {
          items,
          page_info: { has_next_page: true, end_cursor: JSON.stringify({ ...first, rest }) }
        }
      };
    }
    return {
      ok: true,
      data: {
        items,
        page_info: { has_next_page: false, end_cursor: currentPage.end_cursor }
      }
    };
  }

  async function checkShareSource({ input, context, contract, signal, onAuthFailure }) {
    if (!numericId(input?.sourceBmId)) return failure('INVALID_INPUT', '来源 BM 编号无效');
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const bmRes = await fetchVisibleBusinesses({
      apiVersion: contract.apiVersion,
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure
    });
    if (!bmRes.ok) return bmRes;
    const bm = bmRes.data.find(entry => entry.id === input.sourceBmId);
    const allowed = typeof bm?.sharingEligibilityStatus === 'string' &&
      bm.sharingEligibilityStatus.toLowerCase() === 'enabled';
    return { ok: true, data: { sourceBmId: input.sourceBmId, allowed } };
  }

  function checkShareTarget({ input }) {
    if (!numericId(input?.sourceBmId) || !numericId(input?.targetBmId)) {
      return failure('INVALID_INPUT', '请输入合法的数字 BM 编号');
    }
    // Iron Rule #4: partner lists cannot establish whether an arbitrary external BM exists.
    return {
      ok: true,
      data: {
        sourceBmId: input.sourceBmId,
        targetBmId: input.targetBmId,
        scope: 'partners',
        exists: null
      }
    };
  }

  function isPlainObject(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
  }

  function trimStringId(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed || null;
  }

  function extractBizPartnersScripts(html) {
    const payloads = [];
    if (typeof html !== 'string' || !html) return payloads;
    const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    for (const match of html.matchAll(scriptRe)) {
      const attrs = match[1] || '';
      const isJsonType = /\btype\s*=\s*(?:"application\/json"|'application\/json'|application\/json\b)/i.test(attrs);
      const isDataSjs = /\bdata-sjs(?:\s*=|\s|>|$)/i.test(attrs);
      if (!isJsonType || !isDataSjs) continue;
      const body = (match[2] || '').trim();
      if (!body) continue;
      try {
        payloads.push(JSON.parse(body));
      } catch {
        // Ignore unparseable script blocks without leaking raw HTML.
      }
    }
    return payloads;
  }

  function parsePartnerPartition(partition, key, targetBmId) {
    const agencies = partition?.partner_agencies;
    if (!isPlainObject(agencies) || !Array.isArray(agencies.edges) ||
        !isPlainObject(agencies.page_info) || typeof agencies.page_info.has_next_page !== 'boolean') {
      return { seen: true, hit: false, complete: false, invalid: true, targetConflict: false };
    }
    let hit = false;
    let invalid = false;
    let targetConflict = false;
    for (const edge of agencies.edges) {
      const edgeNode = edge?.node;
      const perm = edgeNode?.asset_assigned_permissions;
      const permAgencyId = trimStringId(perm?.agency_business?.id);
      const nodeId = trimStringId(edgeNode?.id);
      if (permAgencyId && nodeId && permAgencyId !== nodeId) {
        invalid = true;
        if (permAgencyId === targetBmId || nodeId === targetBmId) targetConflict = true;
        continue;
      }
      const partnerId = permAgencyId ?? nodeId;
      if (!numericId(partnerId)) {
        invalid = true;
        continue;
      }
      if (partnerId === targetBmId) {
        const isPendingType = perm?.__typename === 'BusinessAssetPartnerAssignedPermissionsPendingPartner';
        if (key === 'pendingPartners') {
          if (!isPendingType || permAgencyId !== targetBmId) {
            targetConflict = true;
            invalid = true;
          } else {
            hit = true;
          }
        } else if (isPendingType) {
          targetConflict = true;
          invalid = true;
        } else {
          hit = true;
        }
      }
    }
    return {
      seen: true,
      hit,
      complete: agencies.page_info.has_next_page === false && !invalid,
      invalid,
      targetConflict
    };
  }

  function isPreloaderKey(value) {
    return typeof value === 'string' && /(?:^adp_|RelayPreloader)/i.test(value);
  }

  function extractRelayPreloaderMap(payloads) {
    const map = new Map();
    const record = (key, vars) => {
      if (!isPreloaderKey(key) || !isPlainObject(vars)) return;
      let entry = map.get(key);
      if (!entry) {
        entry = { bmIds: new Set(), assetIds: new Set(), nodeIds: new Set() };
        map.set(key, entry);
      }
      for (const raw of [vars.businessID, vars.business_id, vars.businessId]) {
        const id = trimStringId(raw);
        if (id) entry.bmIds.add(id);
      }
      for (const raw of [
        vars.assetID,
        vars.asset_id,
        vars.selected_asset_id,
        vars.businessObjectID,
        vars.business_object_id,
        vars.objectID
      ]) {
        const id = trimStringId(raw);
        if (id) entry.assetIds.add(id);
      }
      const nodeId = trimStringId(vars.id);
      if (nodeId) entry.nodeIds.add(nodeId);
    };

    function scan(node) {
      if (Array.isArray(node)) {
        const keys = node.filter(isPreloaderKey);
        if (keys.length) {
          for (const item of node) {
            if (!isPlainObject(item)) continue;
            const vars = item.variables ?? item.params;
            if (isPlainObject(vars)) {
              for (const k of keys) record(k, vars);
            }
          }
        }
        for (const item of node) scan(item);
        return;
      }
      if (!isPlainObject(node)) return;
      const ownKey = node.preloaderID ?? node.preloader_id;
      if (isPreloaderKey(ownKey) && isPlainObject(node.variables ?? node.params)) {
        record(ownKey, node.variables ?? node.params);
      }
      for (const [k, v] of Object.entries(node)) {
        if (isPreloaderKey(k) && isPlainObject(v) && isPlainObject(v.variables ?? v.params)) {
          record(k, v.variables ?? v.params);
        }
        scan(v);
      }
    }

    for (const payload of payloads) scan(payload);
    return map;
  }

  function parseBizPartnersHtml(html, { sourceBmId, objId, pixelId, targetBmId, urlAnchored = false }) {
    const payloads = extractBizPartnersScripts(html);
    const preloaderMap = extractRelayPreloaderMap(payloads);
    const partitionKeys = ['fullControlPartners', 'partialAccessPartners', 'pendingPartners'];
    const state = {
      conflict: false,
      policyPassed: null,
      partitions: {
        fullControlPartners: { seen: false, hit: false, complete: false, invalid: false },
        partialAccessPartners: { seen: false, hit: false, complete: false, invalid: false },
        pendingPartners: { seen: false, hit: false, complete: false, invalid: false }
      }
    };

    const collectAnchors = (candidates) => candidates.map(trimStringId).filter(Boolean);

    function applyPreloaderEntry(entry, scope) {
      if (!entry) return scope;
      for (const id of entry.bmIds) {
        if (id !== sourceBmId) return null;
      }
      for (const id of entry.assetIds) {
        if (id !== objId) return null;
      }
      for (const id of entry.nodeIds) {
        if (id !== sourceBmId && id !== objId) return null;
      }
      return {
        ...scope,
        bmMatched: scope.bmMatched || entry.bmIds.has(sourceBmId) || entry.nodeIds.has(sourceBmId),
        assetMatched: scope.assetMatched || entry.assetIds.has(objId) || entry.nodeIds.has(objId)
      };
    }

    function walk(node, scope) {
      if (Array.isArray(node)) {
        let arrayScope = scope;
        for (const item of node) {
          if (isPreloaderKey(item) && preloaderMap.has(item)) {
            arrayScope = applyPreloaderEntry(preloaderMap.get(item), arrayScope);
            if (!arrayScope) return;
          }
        }
        for (const item of node) walk(item, arrayScope);
        return;
      }
      if (!isPlainObject(node)) return;

      let currentScope = scope;
      const ownPreloader = node.preloaderID ?? node.preloader_id;
      if (isPreloaderKey(ownPreloader) && preloaderMap.has(ownPreloader)) {
        currentScope = applyPreloaderEntry(preloaderMap.get(ownPreloader), currentScope);
        if (!currentScope) return;
      }

      const businessContainerId = Object.hasOwn(node, 'canViewAllBusinessAssets') ? trimStringId(node.id) : null;
      const frameBmIds = collectAnchors([
        node.variables?.businessID,
        node.variables?.business_id,
        node.variables?.businessId,
        node.params?.businessID,
        node.params?.business_id,
        node.business?.id,
        node.business_context?.id,
        node.owning_business?.id,
        node.owningBusiness?.id,
        node.business_id,
        node.businessID,
        businessContainerId
      ]);
      if (frameBmIds.some(id => id !== sourceBmId)) return;

      const frameAssetIds = collectAnchors([
        node.variables?.assetID,
        node.variables?.asset_id,
        node.variables?.selected_asset_id,
        node.variables?.businessObjectID,
        node.variables?.business_object_id,
        node.params?.assetID,
        node.params?.asset_id
      ]);
      if (frameAssetIds.some(id => id !== objId)) return;

      const nextScope = {
        ...currentScope,
        bmMatched: currentScope.bmMatched || frameBmIds.length > 0,
        assetMatched: currentScope.assetMatched || frameAssetIds.length > 0
      };

      const hasPolicy = Object.hasOwn(node, 'can_viewer_assign_to_agency_business_result');
      const hasPartition = partitionKeys.some(key => Object.hasOwn(node, key));
      if (hasPolicy || hasPartition) {
        const nodeAssetIds = collectAnchors([node.id, node.business_object_id, node.assetID]);
        const nodeBmIds = collectAnchors([
          node.owning_business?.id,
          node.owningBusiness?.id,
          node.business?.id,
          node.business_id,
          node.businessID
        ]);
        const wrongTypename = typeof node.__typename === 'string' &&
          ['AdAccount', 'Page', 'Business', 'User'].includes(node.__typename);
        const assetValid = !wrongTypename &&
          nodeAssetIds.every(id => id === objId) &&
          (nodeAssetIds.length > 0 || nextScope.assetMatched || (urlAnchored && nextScope.inCanViewAllAssets));
        const bmValid = nodeBmIds.every(id => id === sourceBmId) &&
          (nodeBmIds.length > 0 || nextScope.bmMatched || urlAnchored);

        if (assetValid && bmValid) {
          if (hasPolicy) {
            const policy = node.can_viewer_assign_to_agency_business_result;
            if (policy !== null && policy !== undefined) {
              if (!isPlainObject(policy) || typeof policy.did_pass_policy !== 'boolean') {
                state.conflict = true;
              } else if (state.policyPassed !== null && state.policyPassed !== policy.did_pass_policy) {
                state.conflict = true;
              } else {
                state.policyPassed = policy.did_pass_policy;
              }
            }
          }
          for (const key of partitionKeys) {
            if (!Object.hasOwn(node, key)) continue;
            const parsed = parsePartnerPartition(node[key], key, targetBmId);
            if (parsed.targetConflict) state.conflict = true;
            const prev = state.partitions[key];
            if (!prev.seen) {
              state.partitions[key] = {
                seen: true,
                hit: parsed.hit,
                complete: parsed.complete,
                invalid: parsed.invalid
              };
            } else if (prev.hit !== parsed.hit || prev.complete !== parsed.complete || prev.invalid || parsed.invalid) {
              state.conflict = true;
            }
          }
        }
      }

      const skipKeys = new Set([
        'variables',
        'params',
        'can_viewer_assign_to_agency_business_result',
        ...partitionKeys
      ]);
      for (const [key, value] of Object.entries(node)) {
        if (skipKeys.has(key)) continue;
        const childScope = key === 'canViewAllBusinessAssets'
          ? { ...nextScope, inCanViewAllAssets: true }
          : nextScope;
        walk(value, childScope);
      }
    }

    for (const payload of payloads) {
      walk(payload, { bmMatched: false, assetMatched: false, inCanViewAllAssets: false });
    }

    const { fullControlPartners: full, partialAccessPartners: partial, pendingPartners: pending } = state.partitions;
    const hitCount = [full.hit, partial.hit, pending.hit].filter(Boolean).length;
    if (state.conflict || hitCount > 1) {
      return failure('READ_FAILED', '伙伴核验 · 伙伴分区数据存在冲突，已保守阻断');
    }
    if (pending.hit) {
      return {
        ok: true,
        data: {
          sourceBmId,
          targetBmId,
          pixelId,
          agencyListed: true,
          permissions: {},
          pendingAgreement: {
            agreementId: pixelId,
            sourceBmId,
            targetBmId,
            status: 'pending',
            pixelIds: [pixelId]
          }
        }
      };
    }
    if (full.hit) {
      return {
        ok: true,
        data: {
          sourceBmId,
          targetBmId,
          pixelId,
          agencyListed: true,
          permissions: { advertise: true, analyzeEvents: true }
        }
      };
    }
    if (partial.hit) {
      return {
        ok: true,
        data: {
          sourceBmId,
          targetBmId,
          pixelId,
          agencyListed: true,
          permissions: {}
        }
      };
    }
    if (full.seen && full.complete && !full.invalid &&
        partial.seen && partial.complete && !partial.invalid &&
        pending.seen && pending.complete && !pending.invalid) {
      return {
        ok: true,
        data: {
          sourceBmId,
          targetBmId,
          pixelId,
          agencyListed: false,
          permissions: { advertise: false, analyzeEvents: false },
          pendingAgreement: null,
          ...(state.policyPassed === false ? { uiPolicyBlocked: true } : {})
        }
      };
    }
    const parseDiagnostic = {
      operation: 'readShareEvidence.partnersParse',
      stage: 'incomplete',
      scriptsCount: payloads.length,
      hasPolicy: state.policyPassed !== null,
      fullSeen: full.seen,
      partialSeen: partial.seen,
      pendingSeen: pending.seen
    };
    logLiveWarning('readShareEvidence.partnersParse', {
      stage: `incomplete:scripts=${parseDiagnostic.scriptsCount}:policy=${parseDiagnostic.hasPolicy ? 1 : 0}:full=${parseDiagnostic.fullSeen ? 1 : 0}:partial=${parseDiagnostic.partialSeen ? 1 : 0}:pending=${parseDiagnostic.pendingSeen ? 1 : 0}`,
      channel: 'browser-session',
      mode: 'live',
      errorCode: 'READ_FAILED',
      scriptsCount: parseDiagnostic.scriptsCount,
      hasPolicy: parseDiagnostic.hasPolicy,
      fullSeen: parseDiagnostic.fullSeen,
      partialSeen: parseDiagnostic.partialSeen,
      pendingSeen: parseDiagnostic.pendingSeen
    });
    return {
      ...failure('READ_FAILED', '伙伴核验 · 伙伴分区信息不完整或存在未读续页，权限待核验'),
      diagnostic: parseDiagnostic
    };
  }

  async function fetchBizPartnersPage({ sourceBmId, objId, contract, signal, onAuthFailure }) {
    const pathParts = Array.isArray(contract?.path) ? contract.path : [];
    if (!pathParts.length) return failure('CONTRACT_UNCONFIGURED', '缺少合作伙伴页路径契约');
    const url = new URL('/' + pathParts.join('/'), 'https://business.facebook.com');
    url.searchParams.set('business_id', sourceBmId);
    url.searchParams.set('selected_asset_id', objId);
    url.searchParams.set('selected_asset_type', 'events-dataset-new');
    url.searchParams.set('detail_view_tab', 'PARTNERS');

    const changedBefore = await identityError(signal);
    if (changedBefore) return changedBefore;
    const stop = requestIdentities.get(signal).beforeSend();
    if (stop) return stop;

    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      },
      credentials: 'include',
      cache: 'no-store',
      redirect: 'follow',
      signal
    });
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    const stopHttp = httpStop(response, onAuthFailure);
    if (stopHttp) return stopHttp;

    const prelimIssue = detectAuthPageIssue(response, '');
    let parsedFinalUrl = null;
    if (response?.url) {
      parsedFinalUrl = URL.parse(response.url);
      if (!parsedFinalUrl || parsedFinalUrl.protocol !== 'https:' || parsedFinalUrl.username || parsedFinalUrl.password) {
        onAuthFailure();
        return failure('IDENTITY_UNVERIFIED', '伙伴页来源无效，请重新核验');
      }
      if (parsedFinalUrl.origin !== 'https://business.facebook.com') {
        if (prelimIssue && parsedFinalUrl.origin === 'https://www.facebook.com') {
          if (prelimIssue.code !== 'RATE_LIMITED') onAuthFailure();
          return prelimIssue;
        }
        onAuthFailure();
        return failure('IDENTITY_UNVERIFIED', '伙伴页来源不匹配，请重新核验');
      }
    }
    if (prelimIssue) {
      if (prelimIssue.code !== 'RATE_LIMITED') onAuthFailure();
      return prelimIssue;
    }

    let text;
    try {
      text = await response.text();
    } catch {
      return failure('READ_FAILED', '伙伴核验 · 读取资产合作伙伴页失败');
    }
    const changedAfter = await identityError(signal);
    if (changedAfter) return changedAfter;

    const bodyIssue = detectAuthPageIssue(response, text);
    if (bodyIssue) {
      if (bodyIssue.code !== 'RATE_LIMITED') onAuthFailure();
      return bodyIssue;
    }
    if (!response.ok) {
      logLiveWarning('readShareEvidence.partnersPage', { stage: 'http', status: response.status });
      return failure('READ_FAILED', '伙伴核验 · 读取资产合作伙伴页失败');
    }
    let urlAnchored = false;
    if (parsedFinalUrl) {
      if (parsedFinalUrl.searchParams.get('business_id') !== sourceBmId ||
          parsedFinalUrl.searchParams.get('selected_asset_id') !== objId) {
        logLiveWarning('readShareEvidence.partnersPage', { stage: 'url-scope-mismatch' });
        return failure('READ_FAILED', '伙伴核验 · 伙伴页归属参数与所选 BM 或资产不符');
      }
      urlAnchored = true;
    }
    return { ok: true, data: { html: text, urlAnchored } };
  }

  async function verifyCandidateBanners({
    rows,
    bmId,
    pixelId,
    contract,
    signal,
    onAuthFailure,
    operation,
    errorCode = 'READ_FAILED',
    label = '权限待核验'
  }) {
    const candidates = rows.filter(row => row.uiId === null || row.uiId === pixelId);
    if (!candidates.length) {
      return { ok: true, matches: [] };
    }
    let stopHit = false;
    let fatalStop = null;
    const banners = await runWithConcurrency(
      candidates,
      BANNER_CONCURRENCY,
      async row => {
        const banner = await verifyDatasetBanner({
          bmId,
          objId: row.objId,
          contract,
          signal,
          onAuthFailure,
          operation
        });
        if (!banner.ok) {
          stopHit = true;
          if (globalStops.has(banner.code) || banner.code === 'CONTRACT_UNCONFIGURED') {
            fatalStop ??= banner;
          }
        }
        return banner;
      },
      { shouldStop: () => Boolean(stopHit || signal?.aborted) }
    );
    if (fatalStop) {
      return { ok: false, error: fatalStop };
    }
    const verifiedMatches = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const row = candidates[i];
      const banner = banners[i];
      if (!banner || !banner.ok) {
        if (banner && (globalStops.has(banner.code) || banner.code === 'CONTRACT_UNCONFIGURED')) {
          return { ok: false, error: banner };
        }
        return { ok: false, error: failure(errorCode, `${label} · 像素对象互证失败`) };
      }
      if (banner.data.pixelId === pixelId) {
        if (row.uiId !== null && row.uiId !== banner.data.pixelId) {
          return { ok: false, error: failure(errorCode, `${label} · 像素业务编号与状态横幅不一致`) };
        }
        verifiedMatches.push(row);
      } else if (row.uiId === pixelId) {
        return { ok: false, error: failure(errorCode, `${label} · 状态横幅返回的像素编号与所选像素不符`) };
      }
    }
    return { ok: true, matches: verifiedMatches };
  }

  /** Resolve a single unambiguous BizKit dataset object (OBJ1) for a pixel (P1) under bmId. */
  async function resolveSingleDatasetObject({ bmId, pixelId, contract, signal, onAuthFailure, operation, bannerOperation, label }) {
    const collected = await collectBizDatasets({
      bmId,
      contract,
      signal,
      onAuthFailure,
      operation,
      pixelId
    });
    if (!collected.ok) return { ok: false, error: collected.error };
    if (!collected.complete || collected.hasConflict) {
      return { ok: false, error: failure('READ_FAILED', `${label} · 资产列表分页不完整或对象映射冲突`) };
    }
    const bannerRes = await verifyCandidateBanners({
      rows: collected.rows,
      bmId,
      pixelId,
      contract,
      signal,
      onAuthFailure,
      operation: bannerOperation,
      errorCode: 'READ_FAILED',
      label
    });
    if (!bannerRes.ok) return bannerRes;
    const verifiedMatches = bannerRes.matches;
    if (verifiedMatches.length !== 1) {
      return {
        ok: false,
        error: failure(
          'READ_FAILED',
          verifiedMatches.length > 1
            ? `${label} · 同一像素命中多个数据集对象，已保守阻断`
            : `${label} · 未在当前来源 BM 核实到该像素的数据集对象`
        )
      };
    }
    return { ok: true, data: verifiedMatches[0] };
  }

  async function readShareEvidence({ input, context, contract, signal, onAuthFailure }) {
    const bad = validatePublicInput('readShareEvidence', input, context);
    if (bad) return bad;
    const { sourceBmId, targetBmId, pixelId } = input;
    const resolved = await resolveSingleDatasetObject({
      bmId: sourceBmId,
      pixelId,
      contract,
      signal,
      onAuthFailure,
      operation: 'readShareEvidence',
      bannerOperation: 'readShareEvidence.banner',
      label: '伙伴核验'
    });
    if (!resolved.ok) return resolved.error;
    const pageRes = await fetchBizPartnersPage({
      sourceBmId,
      objId: resolved.data.objId,
      contract,
      signal,
      onAuthFailure
    });
    if (!pageRes.ok) return pageRes;
    return parseBizPartnersHtml(pageRes.data.html, {
      sourceBmId,
      objId: resolved.data.objId,
      pixelId,
      targetBmId,
      urlAnchored: pageRes.data.urlAnchored
    });
  }

  function evaluateShareReceipt(rawResults, { objId, targetBmId }) {
    const results = Array.isArray(rawResults)
      ? rawResults
      : (isPlainObject(rawResults) ? [rawResults] : []);
    if (results.length === 0) {
      logLiveWarning('sharePixel', { stage: 'unverified-receipt' });
      return failure('RESULT_UNKNOWN', '提交结果待核验 · 分享回执缺少明确成功标识');
    }
    for (const item of results) {
      if (!isPlainObject(item)) {
        logLiveWarning('sharePixel', { stage: 'unverified-receipt' });
        return failure('RESULT_UNKNOWN', '提交结果待核验 · 分享回执格式异常');
      }
      const resultType = typeof item.result_type === 'string' ? item.result_type.trim().toUpperCase() : '';
      const hasPolicyBlock = item.did_pass_policy === false ||
        (Array.isArray(item.failing_rules) && item.failing_rules.length > 0) ||
        /POLICY|NOT_ALLOWED/i.test(String(item.error_type ?? item.reason ?? ''));
      const hasFailure = resultType === 'FAILURE' || Boolean(item.error) || item.error_code != null || hasPolicyBlock;
      if (hasFailure) {
        if (hasPolicyBlock) {
          logLiveWarning('sharePixel', { stage: 'policy-rejected' });
          return failure('SOURCE_RESTRICTED', '来源 BM 分享受限 · 平台拒绝了该项合作伙伴分享');
        }
        logLiveWarning('sharePixel', { stage: 'mutation-rejected' });
        return failure('ITEM_FAILED', '平台拒绝了该项分享操作');
      }
    }
    for (const item of results) {
      const resultType = typeof item.result_type === 'string' ? item.result_type.trim().toUpperCase() : '';
      if (resultType !== 'SUCCESS') {
        logLiveWarning('sharePixel', { stage: 'unverified-receipt' });
        return failure('RESULT_UNKNOWN', '提交结果待核验 · 分享回执缺少明确成功标识');
      }
      const returnedAsset = trimStringId(item.asset_id ?? item.assetID ?? item.business_object_id);
      const returnedPartner = trimStringId(item.partner_business_id ?? item.to_business_id ?? item.business_id ?? item.partner?.id);
      if ((returnedAsset !== null && returnedAsset !== objId) ||
          (returnedPartner !== null && returnedPartner !== targetBmId)) {
        logLiveWarning('sharePixel', { stage: 'unverified-receipt' });
        return failure('RESULT_UNKNOWN', '提交结果待核验 · 分享回执与目标资产或接收方 BM 不符');
      }
    }
    return { ok: true };
  }

  async function sharePixel({ input, context, contract, signal, onAuthFailure }) {
    const bad = validatePublicInput('sharePixel', input, context);
    if (bad) return bad;
    const { sourceBmId, targetBmId, pixelId } = input;
    if (sourceBmId === targetBmId) {
      return failure('INVALID_INPUT', '来源 BM 与目标 BM 不能相同');
    }
    const taskIDs = contract?.constants?.taskIDs;
    const surfaceParams = contract?.constants?.surfaceParams;
    const validTasks = Array.isArray(taskIDs) && taskIDs.length > 0 && taskIDs.every(id => numericId(id));
    const validSurface = isPlainObject(surfaceParams) && Object.keys(surfaceParams).length > 0 &&
      Object.entries(surfaceParams).every(([k, v]) => k.trim().length > 0 && Boolean(cleanBizValue(v)));
    if (contract.strategy !== 'graphql' || !cleanBizValue(contract.graphql?.friendlyName) ||
        !numericId(contract.graphql?.docId) || !validTasks || !validSurface) {
      return failure('CONTRACT_UNCONFIGURED', '分享写入契约尚未核实');
    }
    // Use GET copy for pre-flight reads so read failures return READ_FAILED, never RESULT_UNKNOWN.
    const readContract = { ...contract, method: 'GET' };
    const resolved = await resolveSingleDatasetObject({
      bmId: sourceBmId,
      pixelId,
      contract: readContract,
      signal,
      onAuthFailure,
      operation: 'sharePixel.assets',
      bannerOperation: 'sharePixel.banner',
      label: '分享前核验'
    });
    if (!resolved.ok) return resolved.error;

    const res = await callBizGraphql({
      friendlyName: contract.graphql.friendlyName,
      docId: contract.graphql.docId,
      crn: contract.graphql.crn,
      bmId: sourceBmId,
      variables: {
        businessID: sourceBmId,
        assetID: resolved.data.objId,
        surfaceParams,
        toBusinessID: targetBmId,
        taskIDs,
        shouldFetchPartnerName: false,
        qplJoinID: null
      },
      signal,
      contract,
      onAuthFailure,
      operation: 'sharePixel'
    });
    invalidateBmCaches([sourceBmId, targetBmId]);
    if (!res.ok) return res;

    const verified = evaluateShareReceipt(
      res.data?.data?.business_settings_add_partner_to_asset_connection?.results,
      { objId: resolved.data.objId, targetBmId }
    );
    if (!verified.ok) return verified;
    return { ok: true, data: publicAcknowledgment('sharePixel', input, { success: true }) };
  }

  async function verifyPendingAssetNotice({ bmId, row, contract, signal, onAuthFailure, operation }) {
    const noticeQuery = contract?.graphqlQueries?.pendingNotice;
    if (!cleanBizValue(noticeQuery?.friendlyName) || !numericId(noticeQuery?.docId)) {
      return { ok: false, error: failure('CONTRACT_UNCONFIGURED', '缺少待接受资产提示 GraphQL 契约') };
    }
    const res = await callBizGraphql({
      friendlyName: noticeQuery.friendlyName,
      docId: noticeQuery.docId,
      crn: noticeQuery.crn,
      bmId,
      variables: { assetID: row.objId, businessID: bmId },
      signal,
      contract,
      onAuthFailure,
      operation
    });
    if (!res.ok) return { ok: false, error: res };
    if (!res.data?.data || !Object.hasOwn(res.data.data, 'asset')) {
      return { ok: false, unverifiable: true };
    }
    const asset = res.data.data.asset;
    if (asset === null) return { ok: true, pending: false };
    if (!asset || typeof asset !== 'object') return { ok: false, unverifiable: true };
    const assetIdMatches = asset.business_object_id === row.objId &&
      (asset.id === undefined || asset.id === null || asset.id === row.objId);
    const assetType = typeof asset.assetType === 'string' ? asset.assetType.trim().toUpperCase() : '';
    const ob = asset.owningBusiness ?? asset.owning_business;
    const ownerId = ob?.id;
    const ownerMatchesList = !row.owningBusiness.hasRawId || row.owningBusiness.id === ownerId;
    if (!assetIdMatches || assetType !== 'EVENTS_DATASET_NEW' || !numericId(ownerId) || ownerId === bmId || !ownerMatchesList) {
      return { ok: false, unverifiable: true };
    }
    return {
      ok: true,
      pending: true,
      owningBusiness: {
        id: ownerId,
        name: cleanBizValue(ob?.name) || row.owningBusiness.name || ''
      }
    };
  }

  async function resolveSingleAssetAgreement({ agreementId, bmId, contract, signal, onAuthFailure, operation }) {
    if (!numericId(agreementId)) return failure('INVALID_INPUT', '协议编号无效');
    const collected = await collectBizDatasets({
      bmId,
      contract,
      signal,
      onAuthFailure,
      operation,
      pixelId: agreementId,
      forceRefresh: operation === 'readAgreementStatus'
    });
    if (!collected.ok) {
      return globalStops.has(collected.error.code) || collected.error.code === 'CONTRACT_UNCONFIGURED'
        ? collected.error
        : failure('AGREEMENT_UNVERIFIED', '协议核验 · 无法核实当前接收方 BM 的资产清单');
    }
    if (!collected.complete || collected.hasConflict) {
      return failure('AGREEMENT_UNVERIFIED', '协议核验 · 资产清单分页不完整或对象映射冲突');
    }
    const bannerRes = await verifyCandidateBanners({
      rows: collected.rows,
      bmId,
      pixelId: agreementId,
      contract,
      signal,
      onAuthFailure,
      operation: `${operation}.banner`,
      errorCode: 'AGREEMENT_UNVERIFIED',
      label: '协议核验'
    });
    if (!bannerRes.ok) return bannerRes.error;
    const verifiedMatches = bannerRes.matches;
    if (verifiedMatches.length !== 1) {
      return failure('AGREEMENT_UNVERIFIED', '协议核验 · 未找到唯一对应的跨 BM 数据集资产');
    }
    const row = verifiedMatches[0];
    if (row.relationshipToBusiness !== 'AGENCY') {
      return failure('AGREEMENT_UNVERIFIED', '协议核验 · 当前资产非跨 BM 代理接收关系');
    }
    if (row.viewerPermissionRequestStatus === 'GRANTED') {
      if (!numericId(row.owningBusiness.id) || row.owningBusiness.id === bmId) {
        return failure('AGREEMENT_UNVERIFIED', '协议核验 · 缺少有效的分享方 BM 归属编号');
      }
      return {
        ok: true,
        data: {
          agreementId,
          pixelId: agreementId,
          sourceBmId: row.owningBusiness.id,
          sourceBmName: row.owningBusiness.name,
          targetBmId: bmId,
          status: 'accepted',
          name: row.name
        }
      };
    }
    const notice = await verifyPendingAssetNotice({
      bmId,
      row,
      contract,
      signal,
      onAuthFailure,
      operation: `${operation}.notice`
    });
    if (!notice.ok) {
      return notice.error && (globalStops.has(notice.error.code) || notice.error.code === 'CONTRACT_UNCONFIGURED')
        ? notice.error
        : failure('AGREEMENT_UNVERIFIED', '协议核验 · 无法正面核实待接受资产状态');
    }
    if (!notice.pending) {
      return failure('AGREEMENT_UNVERIFIED', '协议核验 · 当前资产不处于待接受状态');
    }
    return {
      ok: true,
      data: {
        agreementId,
        pixelId: agreementId,
        sourceBmId: notice.owningBusiness.id,
        sourceBmName: notice.owningBusiness.name,
        targetBmId: bmId,
        status: 'pending',
        statusLabel: '待 B 接受',
        name: row.name
      }
    };
  }

  async function listPendingAgreements({ context, contract, signal, onAuthFailure }) {
    const bmId = context.bmId;
    const collected = await collectBizDatasets({
      bmId,
      contract,
      signal,
      onAuthFailure,
      operation: 'listPendingAgreements',
      markPendingCheck: true
    });
    if (!collected.ok) return collected.error;
    let incomplete = !collected.complete || collected.hasConflict;
    const bannerVerifiedObjIds = new Set();
    const verifiedPending = [];

    const pendingCandidates = collected.rows.filter(
      row => row.relationshipToBusiness === 'AGENCY' && row.viewerPermissionRequestStatus !== 'GRANTED'
    );
    let fatalStop = null;
    const pendingOutcomes = await runWithConcurrency(
      pendingCandidates,
      BANNER_CONCURRENCY,
      async row => {
        const notice = await verifyPendingAssetNotice({
          bmId,
          row,
          contract,
          signal,
          onAuthFailure,
          operation: 'listPendingAgreements.notice'
        });
        if (!notice.ok) {
          if (notice.error && (globalStops.has(notice.error.code) || notice.error.code === 'CONTRACT_UNCONFIGURED')) {
            fatalStop ??= notice.error;
          }
          return { incomplete: true };
        }
        if (!notice.pending) return { skip: true };
        const banner = await verifyDatasetBanner({
          bmId,
          objId: row.objId,
          contract,
          signal,
          onAuthFailure,
          operation: 'listPendingAgreements.banner'
        });
        if (!banner.ok) {
          if (globalStops.has(banner.code) || banner.code === 'CONTRACT_UNCONFIGURED') {
            fatalStop ??= banner;
          }
          return { incomplete: true };
        }
        if (row.uiId !== null && row.uiId !== banner.data.pixelId) {
          return { bannerVerifiedObjId: row.objId, incomplete: true };
        }
        return {
          bannerVerifiedObjId: row.objId,
          entry: {
            p1: banner.data.pixelId,
            objId: row.objId,
            owningBusiness: notice.owningBusiness
          }
        };
      },
      { shouldStop: () => Boolean(fatalStop || signal?.aborted) }
    );
    if (fatalStop) return fatalStop;
    for (const outcome of pendingOutcomes) {
      if (!outcome) {
        incomplete = true;
        continue;
      }
      if (outcome.bannerVerifiedObjId) bannerVerifiedObjIds.add(outcome.bannerVerifiedObjId);
      if (outcome.incomplete) incomplete = true;
      if (outcome.entry) verifiedPending.push(outcome.entry);
    }

    const pendingByP1 = new Map();
    const ambiguousP1s = new Set();
    for (const entry of verifiedPending) {
      if (pendingByP1.has(entry.p1)) {
        ambiguousP1s.add(entry.p1);
        incomplete = true;
      } else {
        pendingByP1.set(entry.p1, entry);
      }
    }
    if (pendingByP1.size > 0) {
      const ambiguityCandidates = collected.rows.filter(
        row => !bannerVerifiedObjIds.has(row.objId) && (row.uiId === null || pendingByP1.has(row.uiId))
      );
      let ambiguityStop = null;
      const ambiguityOutcomes = await runWithConcurrency(
        ambiguityCandidates,
        BANNER_CONCURRENCY,
        async row => {
          const banner = await verifyDatasetBanner({
            bmId,
            objId: row.objId,
            contract,
            signal,
            onAuthFailure,
            operation: 'listPendingAgreements.ambiguity'
          });
          if (!banner.ok) {
            if (globalStops.has(banner.code) || banner.code === 'CONTRACT_UNCONFIGURED') {
              ambiguityStop ??= banner;
            }
            return { row, ok: false };
          }
          return { row, ok: true, pixelId: banner.data.pixelId };
        },
        { shouldStop: () => Boolean(ambiguityStop || signal?.aborted) }
      );
      if (ambiguityStop) return ambiguityStop;
      for (const outcome of ambiguityOutcomes) {
        if (!outcome) {
          incomplete = true;
          continue;
        }
        const { row } = outcome;
        if (!outcome.ok) {
          incomplete = true;
          if (row.uiId !== null) ambiguousP1s.add(row.uiId);
          continue;
        }
        if (row.uiId !== null && row.uiId !== outcome.pixelId) {
          incomplete = true;
          ambiguousP1s.add(row.uiId);
          continue;
        }
        if (pendingByP1.has(outcome.pixelId)) {
          ambiguousP1s.add(outcome.pixelId);
          incomplete = true;
        }
      }
    }
    const items = [];
    for (const [p1, entry] of pendingByP1) {
      if (ambiguousP1s.has(p1)) continue;
      items.push({
        agreementId: p1,
        sourceBmId: entry.owningBusiness.id,
        sourceBmName: entry.owningBusiness.name,
        pixelIds: [p1],
        pixelIdsComplete: true,
        status: 'pending',
        statusLabel: '待 B 接受',
        pendingKind: 'single-asset'
      });
    }
    return {
      ok: true,
      data: {
        items,
        page_info: {
          has_next_page: incomplete ? undefined : false,
          end_cursor: null
        }
      }
    };
  }

  async function listAgreementAssets({ input, context, contract, signal, onAuthFailure }) {
    const resolved = await resolveSingleAssetAgreement({
      agreementId: input?.agreementId,
      bmId: context.bmId,
      contract,
      signal,
      onAuthFailure,
      operation: 'listAgreementAssets'
    });
    if (!resolved.ok) return resolved;
    return {
      ok: true,
      data: {
        agreementId: resolved.data.agreementId,
        items: [{
          assetType: 'pixel',
          businessId: resolved.data.pixelId,
          name: resolved.data.name
        }],
        page_info: { has_next_page: false, end_cursor: null }
      }
    };
  }

  async function readAgreementStatus({ input, context, contract, signal, onAuthFailure }) {
    const resolved = await resolveSingleAssetAgreement({
      agreementId: input?.agreementId,
      bmId: context.bmId,
      contract,
      signal,
      onAuthFailure,
      operation: 'readAgreementStatus'
    });
    if (!resolved.ok) return resolved;
    return {
      ok: true,
      data: {
        agreementId: resolved.data.agreementId,
        sourceBmId: resolved.data.sourceBmId,
        targetBmId: resolved.data.targetBmId,
        status: resolved.data.status,
        ...(resolved.data.statusLabel ? { statusLabel: resolved.data.statusLabel } : {})
      }
    };
  }

  function resolveConsistent(values, normalize = v => v) {
    const present = [];
    for (const raw of values) {
      if (raw === undefined || raw === null) continue;
      const str = String(raw).trim();
      if (!str) continue;
      present.push(normalize(str));
    }
    const unique = [...new Set(present)];
    if (unique.length > 1) return { conflict: true, value: null };
    return { conflict: false, value: unique[0] ?? null };
  }

  function parseBizDatasetEdge(edge) {
    if (!edge || typeof edge !== 'object') return { conflict: true };
    const node = edge.node;
    const renderObj = edge.nameColumn?.bizkit_settings_render_strategy_no_business_id?.business_object;
    const assetTypeRes = resolveConsistent(
      [node?.assetType, renderObj?.business_asset_type, node?.business_asset_type],
      v => v.toUpperCase()
    );
    if (assetTypeRes.conflict || !assetTypeRes.value) return { conflict: true };
    if (!['EVENTS_DATASET_NEW', 'PIXEL'].includes(assetTypeRes.value)) {
      return { skip: true };
    }
    const objIdRes = resolveConsistent([
      renderObj?.business_object_id,
      node?.business_object_id,
      node?.__typename === 'OffsiteSignalContainerBusinessObject' ? node?.id : undefined
    ]);
    if (objIdRes.conflict || !numericId(objIdRes.value)) return { conflict: true };
    const uiIdRes = resolveConsistent([renderObj?.business_object_ui_id, node?.business_object_ui_id]);
    if (uiIdRes.conflict || (uiIdRes.value !== null && !numericId(uiIdRes.value))) return { conflict: true };
    const relRes = resolveConsistent(
      [
        node?.relationshipToBusiness,
        node?.business_object_relationship_to_business,
        renderObj?.relationshipToBusiness,
        renderObj?.business_object_relationship_to_business
      ],
      v => v.toUpperCase()
    );
    if (relRes.conflict) return { conflict: true };
    const permReqRes = resolveConsistent(
      [node?.viewer_permission_request_status, renderObj?.viewer_permission_request_status],
      v => v.toUpperCase()
    );
    if (permReqRes.conflict) return { conflict: true };
    const owningIdRes = resolveConsistent([node?.owning_business?.id, renderObj?.owning_business?.id]);
    if (owningIdRes.conflict || (owningIdRes.value !== null && !numericId(owningIdRes.value))) return { conflict: true };
    return {
      skip: false,
      conflict: false,
      row: {
        objId: objIdRes.value,
        uiId: uiIdRes.value,
        assetType: assetTypeRes.value,
        relationshipToBusiness: relRes.value,
        viewerPermissionRequestStatus: permReqRes.value,
        owningBusiness: {
          id: owningIdRes.value,
          hasRawId: owningIdRes.value !== null,
          name: cleanBizValue(node?.owning_business?.name) || cleanBizValue(renderObj?.owning_business?.name) || ''
        },
        name: cleanBizValue(renderObj?.business_object_name) ||
          cleanBizValue(node?.business_object_name) ||
          cleanBizValue(node?.assetName) ||
          cleanBizValue(node?.name) ||
          ''
      }
    };
  }

  function mergeBizDatasetRow(existing, incoming) {
    for (const field of ['uiId', 'assetType', 'relationshipToBusiness', 'viewerPermissionRequestStatus']) {
      if (existing[field] !== null && incoming[field] !== null && existing[field] !== incoming[field]) return false;
      if (existing[field] === null && incoming[field] !== null) existing[field] = incoming[field];
    }
    if (existing.owningBusiness.id !== null && incoming.owningBusiness.id !== null &&
        existing.owningBusiness.id !== incoming.owningBusiness.id) {
      return false;
    }
    if (existing.owningBusiness.id === null && incoming.owningBusiness.id !== null) {
      existing.owningBusiness = incoming.owningBusiness;
    } else if (!existing.owningBusiness.name && incoming.owningBusiness.name) {
      existing.owningBusiness.name = incoming.owningBusiness.name;
    }
    if (!existing.name && incoming.name) existing.name = incoming.name;
    return true;
  }

  async function collectBizDatasets({ bmId, contract, signal, onAuthFailure, operation, pixelId = null, forceRefresh = false, markPendingCheck = false }) {
    const assetListQuery = contract?.graphqlQueries?.assetList;
    if (!cleanBizValue(assetListQuery?.friendlyName) || !numericId(assetListQuery?.docId)) {
      return { ok: false, error: failure('CONTRACT_UNCONFIGURED', '缺少资产列表 GraphQL 契约'), complete: false, rows: [] };
    }
    const binding = signal ? requestIdentities.get(signal) : null;
    const cacheKey = binding ? `${binding.accountId}:${binding.revision}:${binding.attempt}:${bmId}` : null;
    if (forceRefresh && cacheKey) {
      datasetCache.delete(cacheKey);
      datasetInflight.delete(cacheKey);
    }
    if (!forceRefresh && cacheKey && datasetCache.has(cacheKey)) {
      const entry = datasetCache.get(cacheKey);
      const shouldRefresh =
        now() >= entry.expiresAt ||
        (markPendingCheck && entry.checkedPending) ||
        (pixelId && entry.checkedPixels.has(pixelId));
      if (shouldRefresh) {
        datasetCache.delete(cacheKey);
      } else {
        const changed = await identityError(signal);
        if (changed) return { ok: false, error: changed, complete: false, rows: [] };
        const stop = binding.beforeSend?.();
        if (stop) return { ok: false, error: stop, complete: false, rows: [] };
        if (markPendingCheck) entry.checkedPending = true;
        if (pixelId) entry.checkedPixels.add(pixelId);
        return cloneCollected(entry.collected);
      }
    }
    if (!forceRefresh && cacheKey && datasetInflight.has(cacheKey)) {
      const shared = await datasetInflight.get(cacheKey);
      const changed = await identityError(signal);
      if (changed) return { ok: false, error: changed, complete: false, rows: [] };
      const stop = binding.beforeSend?.();
      if (stop) return { ok: false, error: stop, complete: false, rows: [] };
      if (!shared.ok && shared.abortedByCaller && !signal?.aborted) {
        // Fall through to perform own fetch if the earlier inflight caller aborted.
      } else if (shared.ok && shared.complete && !shared.hasConflict) {
        const cached = datasetCache.get(cacheKey);
        if (cached) {
          if (markPendingCheck) cached.checkedPending = true;
          if (pixelId) cached.checkedPixels.add(pixelId);
        }
        return cloneCollected(shared);
      } else {
        return shared;
      }
    }

    let work;
    const fetchDatasets = async () => {
      const rowMap = new Map();
      const seenCursors = new Set();
      let cursor = null;
      let pagesRead = 0;
      let complete = false;
      let hasConflict = false;
      for (;;) {
        const res = await callBizGraphql({
          friendlyName: assetListQuery.friendlyName,
          docId: assetListQuery.docId,
          crn: assetListQuery.crn,
          bmId,
          variables: {
            assetFilters: {},
            assetTypes: ['EVENTS_DATASET_NEW', 'PIXEL'],
            businessID: bmId,
            count: 100,
            cursor,
            globalFilters: {},
            includeDiscoveryAssets: false,
            orderBy: null,
            searchTerm: '',
            id: bmId
          },
          signal,
          contract,
          onAuthFailure,
          operation
        });
        if (!res.ok) {
          if (globalStops.has(res.code) || pagesRead === 0) {
            return { ok: false, error: res, complete: false, rows: [...rowMap.values()], ...(signal?.aborted ? { abortedByCaller: true } : {}) };
          }
          return { ok: true, complete: false, rows: [...rowMap.values()], hasConflict, error: res };
        }
        const node = res.data?.data?.node;
        if (node?.id !== bmId) {
          return {
            ok: false,
            bmMismatch: true,
            error: failure('READ_FAILED', '资产核验 · 返回的资产清单不属于当前接收方 BM'),
            complete: false,
            rows: []
          };
        }
        const connected = node.connected_objects;
        if (!connected || !Array.isArray(connected.edges) || !Object.hasOwn(connected, 'page_info')) {
          if (pagesRead === 0) {
            return {
              ok: false,
              error: failure('READ_FAILED', '资产核验 · 资产列表响应缺少有效的分页结构'),
              complete: false,
              rows: []
            };
          }
          break;
        }
        pagesRead++;
        for (const edge of connected.edges) {
          const parsed = parseBizDatasetEdge(edge);
          if (parsed.skip) continue;
          if (parsed.conflict) {
            hasConflict = true;
            continue;
          }
          const existing = rowMap.get(parsed.row.objId);
          if (existing) {
            if (!mergeBizDatasetRow(existing, parsed.row)) hasConflict = true;
          } else {
            rowMap.set(parsed.row.objId, parsed.row);
          }
        }
        const pageInfo = normalizePageInfo(connected, { requirePageInfo: true, seenCursors });
        if (pageInfo.has_next_page === undefined) {
          complete = false;
          break;
        }
        if (pageInfo.has_next_page === false) {
          complete = true;
          break;
        }
        seenCursors.add(pageInfo.end_cursor);
        cursor = pageInfo.end_cursor;
      }
      const result = { ok: true, complete, rows: [...rowMap.values()], hasConflict };
      if (result.ok && result.complete && !result.hasConflict && cacheKey && datasetInflight.get(cacheKey) === work) {
        const changed = await identityError(signal);
        if (!changed && datasetInflight.get(cacheKey) === work) {
          datasetCache.set(cacheKey, {
            collected: cloneCollected(result),
            expiresAt: now() + BIZ_CACHE_TTL_MS,
            checkedPending: Boolean(markPendingCheck),
            checkedPixels: new Set(pixelId ? [pixelId] : [])
          });
        }
      }
      return result;
    };

    if (!cacheKey) {
      return fetchDatasets();
    }
    work = fetchDatasets().finally(() => {
      if (datasetInflight.get(cacheKey) === work) {
        datasetInflight.delete(cacheKey);
      }
    });
    datasetInflight.set(cacheKey, work);
    return work;
  }

  async function verifyDatasetBanner({ bmId, objId, contract, signal, onAuthFailure, operation }) {
    const bannerQuery = contract?.graphqlQueries?.statusBanner;
    if (!cleanBizValue(bannerQuery?.friendlyName) || !numericId(bannerQuery?.docId)) {
      return failure('CONTRACT_UNCONFIGURED', '缺少资产状态横幅 GraphQL 契约');
    }
    const binding = signal ? requestIdentities.get(signal) : null;
    const bannerKey = binding ? `${binding.accountId}:${binding.revision}:${binding.attempt}:${bmId}:${objId}` : null;
    if (bannerKey && bannerCache.has(bannerKey)) {
      const entry = bannerCache.get(bannerKey);
      if (now() >= entry.expiresAt) {
        bannerCache.delete(bannerKey);
      } else {
        const changed = await identityError(signal);
        if (changed) return changed;
        const stop = binding.beforeSend?.();
        if (stop) return stop;
        return { ok: true, data: { ...entry.data } };
      }
    }
    if (bannerKey && bannerInflight.has(bannerKey)) {
      const shared = await bannerInflight.get(bannerKey);
      const changed = await identityError(signal);
      if (changed) return changed;
      const stop = binding.beforeSend?.();
      if (stop) return stop;
      if (!shared.ok && shared.abortedByCaller && !signal?.aborted) {
        // Fall through to perform own fetch if earlier caller aborted.
      } else {
        return shared.ok ? { ok: true, data: { ...shared.data } } : shared;
      }
    }

    let work;
    const fetchBanner = async () => {
      const res = await callBizGraphql({
        friendlyName: bannerQuery.friendlyName,
        docId: bannerQuery.docId,
        crn: bannerQuery.crn,
        bmId,
        variables: { assetID: objId, businessID: bmId },
        signal,
        contract,
        onAuthFailure,
        operation
      });
      if (!res.ok) {
        return signal?.aborted ? { ...res, abortedByCaller: true } : res;
      }
      const rendered = res.data?.data?.business_object_rendered_in_ui;
      const idCandidates = [rendered?.id, rendered?.business_object_id].filter(v => v !== undefined && v !== null && String(v).trim() !== '');
      const idMatches = idCandidates.length > 0 && idCandidates.every(v => String(v).trim() === objId);
      if (!rendered || rendered.__typename !== 'OffsiteSignalContainerBusinessObject' || !idMatches || !numericId(rendered.primary_container_id)) {
        return { ok: false, mismatch: true, code: 'READ_FAILED', message: '权限待核验 · 像素对象互证失败' };
      }
      const data = { objId, pixelId: rendered.primary_container_id };
      if (bannerKey && bannerInflight.get(bannerKey) === work) {
        const changed = await identityError(signal);
        if (!changed && bannerInflight.get(bannerKey) === work) {
          bannerCache.set(bannerKey, { data: { ...data }, expiresAt: now() + BIZ_CACHE_TTL_MS });
        }
      }
      return { ok: true, data };
    };

    if (!bannerKey) {
      return fetchBanner();
    }
    work = fetchBanner().finally(() => {
      if (bannerInflight.get(bannerKey) === work) {
        bannerInflight.delete(bannerKey);
      }
    });
    bannerInflight.set(bannerKey, work);
    return work;
  }

  const pixelAcceptTransport = createPixelAcceptTransport({
    callAdsGraph,
    resolveToken,
    buildPath,
    validatePublicInput,
    publicAcknowledgment,
    invalidateBmCaches,
    normalizeTransportFailure,
    readAgreementStatus,
    readReceiverPermissions,
    numericId,
    failure
  });

  async function acceptAgreement(args) {
    return pixelAcceptTransport.acceptAgreement(args);
  }

  async function readReceiverPermissions({ input, context, contract, signal, onAuthFailure }) {
    if (!numericId(input?.targetBmId) || !numericId(input?.pixelId)) {
      return failure('INVALID_INPUT', '请核对接收方 BM 与像素编号');
    }
    if (!numericId(context?.bmId) || input.targetBmId !== context.bmId) {
      return failure('IDENTITY_UNVERIFIED', '当前账号或 BM 范围与权限核验请求不符');
    }
    const targetBmId = input.targetBmId;
    const pixelId = input.pixelId;
    const collected = await collectBizDatasets({
      bmId: targetBmId,
      contract,
      signal,
      onAuthFailure,
      operation: 'readReceiverPermissions',
      pixelId
    });
    if (!collected.ok) return collected.error;
    if (!collected.complete || collected.hasConflict) {
      return failure('READ_FAILED', '权限待核验 · 资产列表分页不完整或对象映射冲突');
    }
    const bannerRes = await verifyCandidateBanners({
      rows: collected.rows,
      bmId: targetBmId,
      pixelId,
      contract,
      signal,
      onAuthFailure,
      operation: 'readReceiverPermissions.banner',
      errorCode: 'READ_FAILED',
      label: '权限待核验'
    });
    if (!bannerRes.ok) return bannerRes.error;
    const verifiedMatches = bannerRes.matches;
    if (verifiedMatches.length !== 1) {
      return failure(
        'READ_FAILED',
        verifiedMatches.length > 1
          ? '权限待核验 · 同一像素命中多个数据集对象，已保守阻断'
          : '权限待核验 · 未在当前接收方 BM 核实到该像素的有效投放权限'
      );
    }
    const matched = verifiedMatches[0];
    const isOwner = matched.relationshipToBusiness === 'OWNER' &&
      (!matched.owningBusiness.hasRawId || matched.owningBusiness.id === targetBmId);
    const isAgencyGranted = matched.relationshipToBusiness === 'AGENCY' &&
      matched.viewerPermissionRequestStatus === 'GRANTED' &&
      (!matched.owningBusiness.hasRawId || matched.owningBusiness.id !== targetBmId);
    if (!isOwner && !isAgencyGranted) {
      return failure('READ_FAILED', '权限待核验 · 当前接收方 BM 对该像素尚未确认具备投放权限');
    }
    return {
      ok: true,
      data: {
        targetBmId,
        pixelId,
        permissions: { advertise: true, analyzeEvents: true }
      }
    };
  }

  async function readAssignmentAccount({ input, context, contract, signal, onAuthFailure }) {
    if (!numericId(input?.targetBmId) || !numericId(input?.adAccountId)) {
      return failure('INVALID_INPUT', '请核对接收方 BM 与广告账户编号');
    }
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const pathRes = buildPath(contract.path, { adAccountId: input.adAccountId });
    if (!pathRes.ok) return pathRes;
    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path: pathRes.data,
      method: 'GET',
      params: { fields: 'account_id,name,account_status,disable_reason' },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure
    });
    if (!res.ok) return res;
    const accountId = extractAdAccountBusinessId(res.data);
    if (accountId !== input.adAccountId) {
      return normalizeTransportFailure({
        operation: 'readAssignmentAccount',
        stage: 'identity-mismatch',
        code: 'READ_FAILED',
        message: '广告账户核验 · 返回账户编号与请求不符'
      });
    }
    const status = res.data?.account_status;
    if (typeof status !== 'number') {
      return normalizeTransportFailure({
        operation: 'readAssignmentAccount',
        stage: 'missing-status',
        code: 'READ_FAILED',
        message: '广告账户核验 · 响应缺少账户状态字段'
      });
    }
    const operable = status === 1;
    const reason = operable ? '' : accountStatusReasons.get(status) || `广告账户当前不可用（状态 ${status}）`;
    return {
      ok: true,
      data: {
        targetBmId: input.targetBmId,
        adAccountId: input.adAccountId,
        operable,
        reason
      }
    };
  }

  async function readAssignmentRelation({ input, context, contract, signal, onAuthFailure }) {
    const bad = validatePublicInput('readAssignmentRelation', input, context);
    if (bad) return bad;
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const { targetBmId, pixelId, adAccountId } = input;
    const relationFailure = (stage, message) => {
      const diagnostic = { operation: 'readAssignmentRelation', stage };
      logLiveWarning('readAssignmentRelation', { stage, channel: 'browser-session', mode: 'live', errorCode: 'READ_FAILED' });
      return { ...failure('READ_FAILED', message), diagnostic };
    };
    if (!Array.isArray(contract?.path) || contract.path.length === 0) {
      return failure('CONTRACT_UNCONFIGURED', '账户关联读取契约尚未核实');
    }
    const pathRes = buildPath(contract.path, { pixelId });
    if (!pathRes.ok) return pathRes;
    const pathSegments = pathRes.data;
    const edgePath = '/' + [contract.apiVersion, ...pathSegments].join('/');
    const seenCursors = new Set();
    let after;
    let linked = false;
    for (;;) {
      const page = await callAdsGraph({
        apiVersion: contract.apiVersion,
        path: pathSegments,
        method: 'GET',
        params: {
          business: targetBmId,
          fields: 'id,account_id,name',
          limit: '100',
          ...(after ? { after } : {})
        },
        token: tokenRes.data,
        signal,
        contract,
        onAuthFailure,
        operation: after ? 'readAssignmentRelation.next' : 'readAssignmentRelation',
        edgeParentId: pixelId
      });
      if (!page.ok) return page;
      if (!Array.isArray(page.data?.data)) {
        return relationFailure('invalid-edge-list', '账户关联核验 · 响应缺少广告账户关联清单');
      }
      const pageInfo = normalizePageInfo(page.data, { edgePath, businessId: targetBmId });
      if (pageInfo.has_next_page === undefined ||
          (pageInfo.has_next_page && (!pageInfo.end_cursor || seenCursors.has(pageInfo.end_cursor)))) {
        return relationFailure('invalid-paging', '账户关联核验 · 分页范围或游标无法核实');
      }
      for (const row of page.data.data) {
        const id = extractAdAccountBusinessId(row);
        if (!id) {
          return relationFailure('unidentifiable-account', '账户关联核验 · 清单含无法识别业务编号的广告账户');
        }
        if (id === adAccountId) {
          linked = true;
          break;
        }
      }
      if (linked || !pageInfo.has_next_page) break;
      seenCursors.add(pageInfo.end_cursor);
      after = pageInfo.end_cursor;
    }
    return {
      ok: true,
      data: {
        targetBmId,
        pixelId,
        adAccountId,
        scope: 'pair',
        linked
      }
    };
  }

  async function assignPixel({ input, context, contract, signal, onAuthFailure }) {
    const bad = validatePublicInput('assignPixel', input, context);
    if (bad) return bad;
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const pathRes = buildPath(contract.path, { pixelId: input.pixelId });
    if (!pathRes.ok) return pathRes;
    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path: pathRes.data,
      method: 'POST',
      params: {
        method: 'POST',
        business: input.targetBmId,
        account_id: input.adAccountId
      },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'assignPixel'
    });
    invalidateBmCaches([input.targetBmId]);
    if (!res.ok) return res;
    if (res.data?.success !== true) {
      return normalizeTransportFailure({
        operation: 'assignPixel',
        stage: 'unverified-receipt',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '提交结果待核验 · 广告账户分配回执缺少明确成功标识'
      });
    }
    return { ok: true, data: publicAcknowledgment('assignPixel', input, res.data) };
  }

  const handlers = {
    verifyIdentity,
    listPixels,
    listAdAccounts,
    checkShareSource,
    checkShareTarget,
    readShareEvidence,
    sharePixel,
    listPendingAgreements,
    listAgreementAssets,
    readAgreementStatus,
    acceptAgreement,
    readReceiverPermissions,
    readAssignmentAccount,
    readAssignmentRelation,
    assignPixel
  };

  function recordSuccessDiagnostic(operation, result, startedAt) {
    const durationMs = Math.max(0, Math.round(Date.now() - startedAt));
    const itemCount = operation === 'verifyIdentity' && Array.isArray(result.data?.businesses)
      ? result.data.businesses.length
      : Array.isArray(result.data?.items)
        ? result.data.items.length
        : undefined;
    const hasNextPage = typeof result.data?.page_info?.has_next_page === 'boolean'
      ? result.data.page_info.has_next_page
      : undefined;
    recordDiagnostic({
      operation,
      stage: 'done',
      channel: 'browser-session',
      mode: 'live',
      durationMs,
      ...(itemCount !== undefined ? { itemCount } : {}),
      ...(hasNextPage !== undefined ? { hasNextPage } : {}),
      ...(operation === 'verifyIdentity' ? { identityVerified: true } : {}),
      ok: true
    });
  }

  return async function metaSessionTransport(request) {
    const { operation, input = {}, context = {}, contract } = request ?? {};
    const startedAt = Date.now();
    const method = (contract?.method === 'POST' || ['sharePixel', 'acceptAgreement', 'assignPixel'].includes(operation))
      ? 'POST'
      : 'GET';
    let signal = null;
    try {
      if (request?.signal?.aborted) {
        return normalizeTransportFailure({
          operation,
          stage: 'aborted',
          method,
          code: 'IDENTITY_UNVERIFIED',
          message: '操作环境已切换',
          ...(operation === 'verifyIdentity' ? { identityVerified: false } : {})
        });
      }
      if (operation === 'verifyIdentity') {
        verificationAttempt++;
        verifiedIdentity = null;
        clearSessionCaches();
      }
      const attempt = verificationAttempt;
      await ensureMetaNetRules();
      const currentUserId = await sessionProvider.getCurrentUserId();
      if (!numericId(currentUserId)) {
        return normalizeTransportFailure({
          operation,
          stage: 'login-check',
          method,
          code: 'LOGIN_REQUIRED',
          message: '未检测到当前浏览器的 Facebook 登录会话',
          ...(operation === 'verifyIdentity' ? { identityVerified: false } : {})
        });
      }
      signal = request?.signal ? AbortSignal.any([request.signal]) : new AbortController().signal;
      const beforeSend = () => request?.beforeSend?.({ accountId: currentUserId, bmId: input.bmId ?? context.bmId });
      const stop = beforeSend();
      if (stop) return stop;
      const binding = { accountId: currentUserId, revision: revision(), attempt, beforeSend };
      requestIdentities.set(signal, binding);
      if (operation !== 'verifyIdentity') {
        const scopeError = resolveScopeError(operation, input, context, currentUserId);
        if (scopeError) {
          return normalizeTransportFailure({
            operation,
            stage: 'scope-check',
            method,
            failureResult: scopeError
          });
        }
        const bmAllowed = verifiedIdentity?.bmLocked
          ? verifiedIdentity.bmId === context.bmId
          : Boolean(verifiedIdentity?.businesses?.has(context.bmId));
        const roleAllowed = verifiedIdentity?.roleLocked
          ? verifiedIdentity.role === context.role
          : (context.role === 'A' || context.role === 'B');
        if (verifiedIdentity?.accountId !== currentUserId || !bmAllowed || !roleAllowed ||
            verifiedIdentity.revision !== binding.revision) {
          return normalizeTransportFailure({
            operation,
            stage: 'identity-check',
            method,
            code: 'IDENTITY_UNVERIFIED',
            message: '请先核实当前账号和 BM'
          });
        }
      }
      const handler = handlers[operation];
      if (!handler) {
        return normalizeTransportFailure({
          operation,
          stage: 'contract-check',
          method,
          code: 'CONTRACT_UNCONFIGURED',
          message: '契约未配置'
        });
      }
      const onAuthFailure = () => {
        clearSessionCaches();
        sessionProvider.invalidate(currentUserId);
      };
      const result = await handler({ input, context, contract, signal, onAuthFailure });
      const changed = await identityError(signal);
      if (changed) {
        return normalizeTransportFailure({
          operation,
          stage: 'identity-changed',
          method,
          failureResult: changed,
          ...(operation === 'verifyIdentity' ? { identityVerified: false } : {})
        });
      }
      if (!result.ok) {
        if (!result.diagnostic && !isFailureRecorded(result)) {
          logLiveWarning(operation, {
            stage: 'operation-failed',
            channel: 'browser-session',
            mode: 'live',
            errorCode: result.code,
            throttled: result.code === 'RATE_LIMITED',
            ...(Number.isFinite(result.retryAt) ? { retryAt: result.retryAt } : {}),
            ...(operation === 'verifyIdentity' ? { identityVerified: false } : {})
          });
        }
        if (globalStops.has(result.code) && result.code !== 'RATE_LIMITED') {
          verificationAttempt++;
          verifiedIdentity = null;
          onAuthFailure();
        }
        return result;
      }
      if (operation === 'verifyIdentity') {
        const businesses = new Set(
          (Array.isArray(result.data.businesses) ? result.data.businesses : [])
            .map(entry => entry?.id)
            .filter(numericId)
        );
        if (numericId(result.data.bmId)) businesses.add(result.data.bmId);
        verifiedIdentity = {
          accountId: currentUserId,
          revision: binding.revision,
          bmId: result.data.bmId,
          role: result.data.role,
          businesses,
          bmLocked: numericId(input?.bmId),
          roleLocked: input?.role === 'A' || input?.role === 'B'
        };
      }
      recordSuccessDiagnostic(operation, result, startedAt);
      return result;
    } catch (error) {
      const changed = signal ? await identityError(signal).catch(() => null) : null;
      if (changed) {
        return normalizeTransportFailure({
          operation,
          stage: 'identity-changed',
          method,
          failureResult: changed,
          ...(operation === 'verifyIdentity' ? { identityVerified: false } : {})
        });
      }
      return normalizeTransportFailure({
        operation,
        stage: 'operation-exception',
        method,
        error,
        ...(operation === 'verifyIdentity' ? { identityVerified: false } : {})
      });
    }
  };
}
