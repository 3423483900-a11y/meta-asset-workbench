import { failure } from './contract-adapter.mjs';
import { ensureMetaNetRules } from './net-rules.mjs';
import { publicAcknowledgment, validatePublicInput } from './public-graph.mjs';
import { logLiveWarning } from './session-diagnostics.mjs';

const ADS_GRAPH_ORIGIN = 'https://adsmanager-graph.facebook.com';
const BIZ_GRAPHQL_URL = 'https://business.facebook.com/api/graphql/';
const numericId = value => typeof value === 'string' && /^\d+$/.test(value);
const globalStops = new Set(['AUTH_MISSING', 'AUTH_EXPIRED', 'IDENTITY_UNVERIFIED', 'LOGIN_REQUIRED', 'SECURITY_CHALLENGE', 'RATE_LIMITED']);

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

function withRetryAfter(result, response) {
  const after = response?.headers?.get?.('Retry-After');
  if (after) {
    const time = /^\d+$/.test(after) ? Date.now() + 1000 * Number(after) : Date.parse(after);
    if (Number.isFinite(time)) result.retryAt = time;
  }
  return result;
}

function httpStop(response, onAuthFailure) {
  if (response.status === 429) return withRetryAfter(failure('RATE_LIMITED', '平台限流，请暂停操作'), response);
  if (response.status === 401) {
    onAuthFailure?.();
    return failure('AUTH_EXPIRED', '当前 Facebook 会话授权已失效，请重新核验');
  }
  return null;
}

const rateLimitCodes = new Set([4, 17, 32, 613]);
const diagnosticCodes = new Set([3, 10, 100, 190, 200, 803, 2635, ...rateLimitCodes]);

function classifyMetaError(response, error, contract, onAuthFailure) {
  const { code, error_subcode: subcode } = error;
  if (code === 190) {
    onAuthFailure();
    return subcode === 459
      ? failure('SECURITY_CHALLENGE', '当前身份需要完成平台安全验证')
      : failure('AUTH_EXPIRED', '当前 Facebook 会话授权已失效，请重新核验');
  }
  if (rateLimitCodes.has(code)) {
    return withRetryAfter(failure('RATE_LIMITED', '平台限流，请暂停操作'), response);
  }
  if (Number.isSafeInteger(code)) {
    const exact = Number.isSafeInteger(subcode) ? contract.errors?.[`${code}.${subcode}`] : null;
    const mapped = exact ?? contract.errors?.[code];
    if (mapped?.code && mapped.message) return withRetryAfter(failure(mapped.code, mapped.message), response);
  }
  return contract.method === 'POST'
    ? failure('ITEM_FAILED', '平台拒绝了该项操作')
    : failure('READ_FAILED', '平台拒绝了本次读取');
}

async function readBusinessResponse(response, contract, operation, onAuthFailure) {
  function report(stage, issue, error) {
    const diagnostic = { operation, stage, status: response.status };
    const code = error?.code;
    const subcode = error?.error_subcode;
    const pair = Number.isSafeInteger(code) && Number.isSafeInteger(subcode) && `${code}.${subcode}`;
    if (Number.isSafeInteger(code) && (diagnosticCodes.has(code) || contract.errors?.[code] || (pair && contract.errors?.[pair]))) {
      diagnostic.code = code;
      if ((code === 190 && subcode === 459) || (pair && contract.errors?.[pair])) diagnostic.subcode = subcode;
    }
    logLiveWarning(operation, diagnostic);
    const ref = diagnostic.code === undefined ? '' : ' · ' + [diagnostic.code, diagnostic.subcode].filter(Number.isInteger).join('/');
    return { ...issue, diagnostic, message: `${issue.message}（${operation} · ${stage} · HTTP ${response.status}${ref}）` };
  }

  const stop = httpStop(response, onAuthFailure);
  if (stop) return report('http', stop);
  const uncertain = () => contract.method === 'POST'
    ? failure('RESULT_UNKNOWN', '提交结果待核验')
    : failure('READ_FAILED', '读取失败，请重新核验');
  let body;
  try {
    body = parseJsonBody(await response.text());
  } catch {
    return report('invalid-response', uncertain());
  }
  const errors = [body?.error, ...(Array.isArray(body?.errors) ? body.errors : [])].filter(Boolean);
  const error = errors.find(item => item.code === 190) ?? errors.find(item => rateLimitCodes.has(item.code)) ?? errors[0];
  if (error) {
    const result = report('response', classifyMetaError(response, error, contract, onAuthFailure), error);
    if (operation === 'readShareEvidence' && error.code === 100 && typeof error.message === 'string' &&
        /\b(?:nonexisting|nonexistent|unknown) field\b/i.test(error.message) && /\bpermitted_tasks\b/.test(error.message)) {
      result.unavailablePermissionField = true;
    }
    return result;
  }
  if (!response.ok) return report('http', uncertain());
  return { ok: true, data: body };
}

function parseJsonBody(text) {
  const cleaned = typeof text === 'string' ? text.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;\s*/, '') : '';
  return JSON.parse(cleaned);
}

/**
 * Strictly follow Iron Rule #3 and V1-RETRO:
 * - Only page_info.has_next_page === true (or valid Graph paging.next + cursors.after) allows continuation.
 * - Corrupt or contradictory paging metadata yields has_next_page: undefined so callers never treat an
 *   incomplete read as a verified terminal page.
 */
function normalizePageInfo(container, { expectedOrigin = ADS_GRAPH_ORIGIN, edgePath, businessId } = {}) {
  if (edgePath && container?.paging && Object.hasOwn(container.paging, 'next')) {
    const next = URL.parse(container.paging.next);
    const after = container.paging.cursors?.after;
    const businesses = next?.searchParams.getAll('business') ?? [];
    if (!next || next.origin !== expectedOrigin || next.pathname !== edgePath ||
        (businesses.length > 0 && (businesses.length !== 1 || businesses[0] !== businessId)) ||
        typeof after !== 'string' || !after.trim() || next.searchParams.getAll('after').length !== 1 ||
        next.searchParams.get('after') !== after ||
        (Object.hasOwn(container,'page_info') && (container.page_info?.has_next_page !== true || container.page_info.end_cursor !== after))) {
      return { has_next_page: undefined, end_cursor: null };
    }
  }
  if (container && Object.hasOwn(container, 'page_info')) {
    const info = container.page_info;
    const cursor = typeof info?.end_cursor === 'string' && info.end_cursor.trim()
      ? info.end_cursor
      : null;
    if (!info || typeof info !== 'object' || Array.isArray(info) || typeof info.has_next_page !== 'boolean') {
      return { has_next_page: undefined, end_cursor: cursor };
    }
    return { has_next_page: info.has_next_page, end_cursor: cursor };
  }
  if (!container || !Object.hasOwn(container, 'paging')) {
    return { has_next_page: false, end_cursor: null };
  }
  const paging = container.paging;
  if (!paging || typeof paging !== 'object' || Array.isArray(paging)) {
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
  if (nextUrl.origin !== expectedOrigin || !after ||
      (nextUrl.searchParams.has('after') && nextUrl.searchParams.get('after') !== after)) {
    return { has_next_page: undefined, end_cursor: after };
  }
  return { has_next_page: true, end_cursor: after };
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

function extractAdAccountBusinessId(row) {
  if (numericId(row?.account_id)) return row.account_id;
  if (numericId(row?.legacy_account_id)) return row.legacy_account_id;
  if (numericId(row?.business_object_ui_id)) return row.business_object_ui_id;
  const actMatch = typeof row?.id === 'string' ? /^act_(\d+)$/.exec(row.id) : null;
  if (actMatch) return actMatch[1];
  return null;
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
    const substituted = part.replace(/\{(\w+)\}/g, (_, key) => {
      const val = params[key];
      if (!numericId(val)) throw Object.assign(new Error('业务编号无效'), { failure: failure('INVALID_INPUT', '业务编号无效') });
      return val;
    });
    resolved.push(substituted);
  }
  return resolved;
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

export function createMetaSessionTransport({ sessionProvider, fetchImpl = globalThis.fetch } = {}) {
  if (!sessionProvider) throw new Error('sessionProvider is required');
  // A caller can reuse its cancellation signal for parallel operations. Each
  // dispatch therefore binds its own signal to the identity it verified.
  const requestIdentities = new WeakMap();
  let verificationAttempt = 0;
  let verifiedIdentity = null;
  const revision = () => sessionProvider.getSessionRevision?.() ?? 0;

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
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        search.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
      }
    }
    search.set('suppress_http_code', '1');
    search.set('locale', 'en_US');
    const init = {
      method,
      headers: { Authorization: 'Bearer ' + token },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal
    };
    if (method === 'GET') {
      url.search = search.toString();
    } else {
      init.headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
      init.body = search;
    }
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
    if (!finalUrl || finalUrl.origin !== url.origin || finalUrl.pathname !== url.pathname ||
        ['after','business'].some(key => finalUrl.searchParams.getAll(key).length !== url.searchParams.getAll(key).length ||
          finalUrl.searchParams.get(key) !== url.searchParams.get(key)) ||
        (Object.hasOwn(result.data ?? {},'id') && result.data.id !== edgeParentId)) {
      return failure('READ_FAILED', '清单核验 · 当前页的所属资产、读取范围或游标无法核实');
    }
    return { ...result, edgeParentId: finalUrl.pathname.split('/').at(-2) };
  }

  async function callBizGraphql({ friendlyName, docId, query, variables, signal, contract, onAuthFailure, operation = contract.operation }) {
    const dtsgRes = typeof sessionProvider.getDtsgTokens === 'function'
      ? await sessionProvider.getDtsgTokens({ signal })
      : await sessionProvider.getWebSession({ signal });
    if (!dtsgRes.ok) return dtsgRes;
    const { fbDtsg, lsd, jazoest } = dtsgRes.data;
    if (!fbDtsg) return failure('AUTH_EXPIRED', '缺少 fb_dtsg 会话校验参数，请刷新 Facebook 登录态');
    const bodyParams = new URLSearchParams();
    bodyParams.set('fb_dtsg', fbDtsg);
    if (lsd) bodyParams.set('lsd', lsd);
    if (jazoest) bodyParams.set('jazoest', jazoest);
    bodyParams.set('fb_api_caller_class', 'RelayModern');
    bodyParams.set('fb_api_req_friendly_name', friendlyName);
    if (docId) bodyParams.set('doc_id', docId);
    if (query) bodyParams.set('q', query);
    if (variables !== undefined) bodyParams.set('variables', JSON.stringify(variables));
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
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: bodyParams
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
          fields: 'partner_relationships.limit(100){id},name,id,verification_status,sharing_eligibility_status,permitted_roles',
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
      const pageInfo = normalizePageInfo(res.data);
      if (pageInfo.has_next_page === undefined) {
        throw new Error('Incomplete businesses paging metadata');
      }
      if (pageInfo.has_next_page !== true || seenCursors.has(pageInfo.end_cursor)) break;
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
    if (!Array.isArray(res.data?.data)) throw new Error('Invalid pixel list');
    const items = res.data.data
      .filter(row => numericId(row?.id))
      .map(row => ({
        businessId: row.id,
        name: typeof row.name === 'string' ? row.name : '',
        assetType: 'pixel'
      }));
    const rawPage = normalizePageInfo(res.data);
    if (rawPage.has_next_page === undefined) {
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
      if (owned !== undefined && !Array.isArray(owned?.data)) throw new Error('Invalid owned_ad_accounts');
      if (client !== undefined && !Array.isArray(client?.data)) throw new Error('Invalid client_ad_accounts');
      const items = [...mapAccounts(owned?.data), ...mapAccounts(client?.data)];
      const ownedPage = owned ? normalizePageInfo(owned) : { has_next_page: false, end_cursor: null };
      const clientPage = client ? normalizePageInfo(client) : { has_next_page: false, end_cursor: null };
      if (ownedPage.has_next_page === undefined || clientPage.has_next_page === undefined) {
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
    if (!Array.isArray(res.data?.data)) throw new Error('Invalid ad account page');
    const items = mapAccounts(res.data.data);
    const currentPage = normalizePageInfo(res.data);
    if (currentPage.has_next_page === undefined) {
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

  async function readShareEvidence({ input, context, contract, signal, onAuthFailure }) {
    const bad = validatePublicInput('readShareEvidence', input, context);
    if (bad) return bad;
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const { sourceBmId, targetBmId, pixelId } = input;
    const queryNestedPartners = fields => callAdsGraph({
      apiVersion: contract.apiVersion,
      path: [pixelId],
      method: 'GET',
      params: { fields },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'readShareEvidence'
    });
    let first = await queryNestedPartners(
      `assigned_partners.limit(100).business(${sourceBmId}){account_id,name,permitted_tasks}`
    );
    if (first.unavailablePermissionField) {
      logLiveWarning('readShareEvidence', { stage: 'permission-field-unavailable' });
      first = await queryNestedPartners(
        `assigned_partners.limit(100).business(${sourceBmId}){account_id,name}`
      );
    }
    if (!first.ok) return first;
    if (first.data?.id !== pixelId) return failure('READ_FAILED', '伙伴核验 · 返回的像素业务编号缺失或不符');
    let container;
    if (Object.hasOwn(first.data ?? {}, 'assigned_partners') && Array.isArray(first.data?.assigned_partners?.data)) {
      container = first.data.assigned_partners;
    } else if (!Object.hasOwn(first.data, 'assigned_partners')) {
      // Meta omits empty nested edges on node reads; verify directly on /{pixelId}/agencies for explicit data:[].
      const edgeRes = await callAdsGraph({
        apiVersion: contract.apiVersion,
        path: [pixelId, 'agencies'],
        method: 'GET',
        params: {
          business: sourceBmId,
          fields: 'id,name',
          limit: '100'
        },
        token: tokenRes.data,
        signal,
        contract,
        onAuthFailure,
        operation: 'readShareEvidence.agencies'
      });
      if (!edgeRes.ok) return edgeRes;
      if (!Array.isArray(edgeRes.data?.data)) return failure('READ_FAILED', '伙伴核验 · 关系清单缺失');
      container = edgeRes.data;
    } else {
      return failure('READ_FAILED', '伙伴核验 · 像素的伙伴清单格式无效');
    }
    const seenCursors = new Set();
    let matched = null;
    for (;;) {
      for (const row of container.data) {
        const partnerId = row?.account_id ?? row?.id;
        if (!numericId(partnerId)) return failure('READ_FAILED', '伙伴核验 · 清单含无法确认的伙伴 BM');
        if (partnerId === targetBmId) {
          matched = row;
          break;
        }
      }
      if (matched) break;
      const pageInfo = normalizePageInfo(container);
      if (pageInfo.has_next_page === undefined) return failure('READ_FAILED', '伙伴核验 · 分页信息不完整');
      if (!pageInfo.has_next_page) break;
      if (!pageInfo.end_cursor || seenCursors.has(pageInfo.end_cursor)) return failure('READ_FAILED', '伙伴核验 · 续页游标缺失或重复');
      seenCursors.add(pageInfo.end_cursor);
      const next = await callAdsGraph({
        apiVersion: contract.apiVersion,
        path: [pixelId, 'agencies'],
        method: 'GET',
        params: {
          business: sourceBmId,
          fields: 'account_id,name,permitted_tasks',
          limit: '100',
          after: pageInfo.end_cursor
        },
        token: tokenRes.data,
        signal,
        contract,
        onAuthFailure,
        operation: 'readShareEvidence.next'
      });
      if (!next.ok) return next;
      if (!Array.isArray(next.data?.data)) return failure('READ_FAILED', '伙伴核验 · 续页缺少伙伴清单');
      container = next.data;
    }

    // This contract reads partners. Only an independent agreement read can certify pendingAgreement.
    return {
      ok: true,
      data: {sourceBmId, targetBmId, pixelId, agencyListed: Boolean(matched), permissions: permissionsFromGrant(matched)}
    };
  }

  async function sharePixel({ input, context, contract, signal, onAuthFailure }) {
    const bad = validatePublicInput('sharePixel', input, context);
    if (bad) return bad;
    if (contract.strategy !== 'graph') return failure('CONTRACT_UNCONFIGURED', '分享写入契约尚未核实');
    const tokenRes = await resolveToken({ operation: 'sharePixel', token: contract.token }, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path: buildPath(contract.path, { pixelId: input.pixelId }),
      method: 'POST',
      params: { business: input.targetBmId, permitted_tasks: JSON.stringify(contract.constants.permitted_tasks) },
      token: tokenRes.data, signal, contract, onAuthFailure, operation: 'sharePixel'
    });
    if (!res.ok) return res;
    return { ok: true, data: publicAcknowledgment('sharePixel', input, res.data) };
  }

  async function listPendingAgreements({ input, context, contract, signal, onAuthFailure }) {
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const path = buildPath(contract.path, { bmId: context.bmId });
    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path,
      method: 'GET',
      params: {
        fields: 'id,from{id,name},to{id,name},status,request_status,assets{id,asset_id,asset_type,name,business_object_ui_id}',
        limit: '100',
        ...(input?.cursor ? { after: input.cursor } : {})
      },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure
    });
    if (!res.ok) return res;
    if (!Array.isArray(res.data?.data)) throw new Error('Invalid pending agreements list');
    const items = [];
    for (const row of res.data.data) {
      const status = normalizeAgreementStatus(row?.request_status ?? row?.status ?? 'PENDING');
      if (status !== 'pending') continue;
      if (row?.to?.id != null && row.to.id !== context.bmId)
        return failure('READ_FAILED', '协议核验 · 返回的协议不属于当前接收方 BM');
      const assetRows = Array.isArray(row.assets) ? row.assets : row.assets?.data;
      const pixelIds = [];
      let pixelIdsComplete = Array.isArray(assetRows) && normalizePageInfo(row.assets).has_next_page === false;
      for (const asset of Array.isArray(assetRows) ? assetRows : []) {
        const type = mapAssetType(asset?.asset_type ?? asset?.type);
        if (type === 'pixel') {
          const id = extractAgreementAssetBusinessId(asset);
          if (id) pixelIds.push(id);
          else pixelIdsComplete = false;
        } else if (!type || type === 'unknown') pixelIdsComplete = false;
      }
      items.push({
        agreementId: numericId(row?.id) ? row.id : null,
        sourceBmId: numericId(row?.from?.id) ? row.from.id : null,
        sourceBmName: typeof row?.from?.name === 'string' ? row.from.name : '',
        pixelIds,
        pixelIdsComplete
      });
    }
    return {
      ok: true,
      data: {
        items,
        page_info: normalizePageInfo(res.data)
      }
    };
  }

  async function listAgreementAssets({ input, context, contract, signal, onAuthFailure }) {
    if (!numericId(input?.agreementId)) return failure('INVALID_INPUT', '协议编号无效');
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const basePath = buildPath(contract.path, { agreementId: input.agreementId });
    const path = input?.cursor ? [...basePath, 'assets'] : basePath;
    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path,
      method: 'GET',
      params: input?.cursor
        ? { fields: 'id,asset_id,asset_type,type,name,business_object_ui_id', limit: '100', after: input.cursor }
        : { fields: 'id,assets.limit(100){id,asset_id,asset_type,type,name,business_object_ui_id}' },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'listAgreementAssets',
      edgeParentId: input.cursor ? input.agreementId : undefined
    });
    if (!res.ok) return res;
    const parentId = input.cursor ? res.edgeParentId : res.data?.id;
    if (parentId !== input.agreementId) {
      return failure('AGREEMENT_UNVERIFIED', '资产清单核验 · 返回的协议编号缺失或与所选协议不符');
    }
    const container = input?.cursor ? res.data : res.data.assets;
    const rawItems = container?.data;
    if (!Array.isArray(rawItems)) throw new Error('Invalid agreement assets list');
    const items = rawItems.map(row => ({
      assetType: mapAssetType(row?.asset_type ?? row?.type ?? row?.__typename),
      businessId: extractAgreementAssetBusinessId(row),
      name: typeof row?.name === 'string' ? row.name : ''
    }));
    const page_info = normalizePageInfo(container, {edgePath: '/' + [contract.apiVersion, parentId, 'assets'].join('/')});
    return {
      ok: true,
      data: {
        agreementId: parentId,
        items,
        page_info
      }
    };
  }

  async function readAgreementStatus({ input, context, contract, signal, onAuthFailure }) {
    if (!numericId(input?.agreementId)) return failure('INVALID_INPUT', '协议编号无效');
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const path = buildPath(contract.path, { agreementId: input.agreementId });
    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path,
      method: 'GET',
      params: { fields: 'id,status,request_status,from{id,name},to{id,name}' },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure
    });
    if (!res.ok) return res;
    const status = normalizeAgreementStatus(res.data?.request_status ?? res.data?.status);
    if (!status || res.data?.id !== input.agreementId || !numericId(res.data?.from?.id) ||
        res.data?.to?.id !== context.bmId) {
      return failure('AGREEMENT_UNVERIFIED', '协议核验 · 协议编号、双方 BM 或协议状态无法对应');
    }
    return {
      ok: true,
      data: {
        agreementId: res.data.id,
        sourceBmId: res.data.from.id,
        targetBmId: res.data.to.id,
        status
      }
    };
  }

  async function acceptAgreement({ input, context, contract, signal, onAuthFailure }) {
    const bad = validatePublicInput('acceptAgreement', input, context);
    if (bad) return bad;
    if (contract.strategy === 'graphql' && contract.graphql) {
      const gql = await callBizGraphql({
        friendlyName: contract.graphql.friendlyName,
        docId: contract.graphql.docId,
        variables: {
          input: {
            client_mutation_id: crypto.randomUUID(),
            actor_id: context.accountId,
            request_id: input.agreementId,
            business_id: input.targetBmId
          }
        },
        signal,
        contract,
        onAuthFailure,
        operation: 'acceptAgreement'
      });
      if (!gql.ok) return gql;
      const rawData = gql.data?.data;
      const payload = rawData?.accept_invitation ?? rawData?.bizkit_accept_invitation;
      const returnedId = payload?.request_id ?? payload?.agreement_id ?? payload?.id;
      const status = payload?.status ?? payload?.request_status;
      const confirmed = returnedId === input.agreementId && payload.success !== false &&
        (status === undefined ? payload.success === true : normalizeAgreementStatus(status) === 'accepted');
      if (!confirmed) {
        logLiveWarning('acceptAgreement', { stage: 'unverified-receipt' });
        throw new Error('Missing positive agreement acceptance confirmation');
      }
      return { ok: true, data: publicAcknowledgment('acceptAgreement', input, { success: true }) };
    }
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const path = buildPath(contract.path, { agreementId: input.agreementId });
    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path,
      method: 'POST',
      params: { request_status: 'APPROVE' },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'acceptAgreement'
    });
    if (!res.ok) return res;
    return { ok: true, data: publicAcknowledgment('acceptAgreement', input, res.data) };
  }

  async function readReceiverPermissions({ input }) {
    if (!numericId(input?.targetBmId) || !numericId(input?.pixelId)) {
      return failure('INVALID_INPUT', '请核对接收方 BM 与像素编号');
    }
    return failure('READ_FAILED', '权限待核验 · 浏览器会话缺少已核实的接收方 BM 逐像素权限读取契约');
  }

  async function readAssignmentAccount({ input, context, contract, signal, onAuthFailure }) {
    if (!numericId(input?.targetBmId) || !numericId(input?.adAccountId)) {
      return failure('INVALID_INPUT', '请核对接收方 BM 与广告账户编号');
    }
    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const path = buildPath(contract.path, { adAccountId: input.adAccountId });
    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path,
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
      throw new Error('Account ID mismatch');
    }
    const status = res.data?.account_status;
    if (typeof status !== 'number') {
      throw new Error('Missing account_status');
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
    const first = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path: [pixelId],
      method: 'GET',
      params: {
        fields: `id,permissible_ad_accounts.limit(100).business(${targetBmId}){account_id,name}`
      },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'readAssignmentRelation'
    });
    if (!first.ok) return first;
    if (first.data?.id !== pixelId) {
      return failure('READ_FAILED','账户关联核验 · 返回的像素业务编号缺失或不符');
    }
    let container;
    if (Object.hasOwn(first.data ?? {}, 'permissible_ad_accounts') &&
        Array.isArray(first.data?.permissible_ad_accounts?.data)) {
      container = first.data.permissible_ad_accounts;
    } else if (!Object.hasOwn(first.data, 'permissible_ad_accounts')) {
      // Meta omits empty nested edges on node reads; verify directly on /{pixelId}/shared_accounts for explicit data:[].
      const edgeRes = await callAdsGraph({
        apiVersion: contract.apiVersion,
        path: [pixelId, 'shared_accounts'],
        method: 'GET',
        params: {
          business: targetBmId,
          fields: 'account_id,name',
          limit: '100'
        },
        token: tokenRes.data,
        signal,
        contract,
        onAuthFailure,
        operation: 'readAssignmentRelation.shared_accounts',
        edgeParentId: pixelId
      });
      if (!edgeRes.ok) return edgeRes;
      if (!Array.isArray(edgeRes.data?.data)) throw new Error('Missing permissible_ad_accounts list');
      container = edgeRes.data;
    } else {
      throw new Error('Missing permissible_ad_accounts list');
    }
    const seenCursors = new Set();
    let linked = false;
    for (;;) {
      const pageInfo = normalizePageInfo(container, {
        edgePath: '/' + [contract.apiVersion, pixelId, 'shared_accounts'].join('/'),
        businessId: targetBmId
      });
      if (pageInfo.has_next_page === undefined || (pageInfo.has_next_page && (!pageInfo.end_cursor || seenCursors.has(pageInfo.end_cursor)))) {
        return failure('READ_FAILED','账户关联核验 · 分页范围或游标无法核实');
      }
      for (const row of container.data) {
        const id = extractAdAccountBusinessId(row);
        if (!id) throw new Error('Unidentifiable ad account');
        if (id === adAccountId) {
          linked = true;
          break;
        }
      }
      if (linked) break;
      if (!pageInfo.has_next_page) break;
      seenCursors.add(pageInfo.end_cursor);
      const next = await callAdsGraph({
        apiVersion: contract.apiVersion,
        path: [pixelId, 'shared_accounts'],
        method: 'GET',
        params: {
          business: targetBmId,
          fields: 'account_id,name',
          limit: '100',
          after: pageInfo.end_cursor
        },
        token: tokenRes.data,
        signal,
        contract,
        onAuthFailure,
        operation: 'readAssignmentRelation.next',
        edgeParentId: pixelId
      });
      if (!next.ok) return next;
      if (!Array.isArray(next.data?.data)) throw new Error('Missing shared_accounts page');
      container = next.data;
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
    const path = buildPath(contract.path, { pixelId: input.pixelId });
    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path,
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
    if (!res.ok) return res;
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

  return async function metaSessionTransport(request) {
    const { operation, input = {}, context = {}, contract } = request;
    if (request.signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    if (operation === 'verifyIdentity') {
      verificationAttempt++;
      verifiedIdentity = null;
    }
    const attempt = verificationAttempt;
    await ensureMetaNetRules();
    const currentUserId = await sessionProvider.getCurrentUserId();
    if (!numericId(currentUserId)) return failure('LOGIN_REQUIRED', '未检测到当前浏览器的 Facebook 登录会话');
    const signal = request.signal ? AbortSignal.any([request.signal]) : new AbortController().signal;
    const beforeSend = () => request.beforeSend?.({accountId:currentUserId,bmId:input.bmId ?? context.bmId});
    const stop = beforeSend();
    if (stop) return stop;
    const binding = { accountId: currentUserId, revision: revision(), attempt, beforeSend };
    requestIdentities.set(signal, binding);
    if (operation !== 'verifyIdentity') {
      const scopeError = resolveScopeError(operation, input, context, currentUserId);
      if (scopeError) return scopeError;
      if (verifiedIdentity?.accountId !== currentUserId || verifiedIdentity.bmId !== context.bmId ||
          verifiedIdentity.role !== context.role || verifiedIdentity.revision !== binding.revision) {
        return failure('IDENTITY_UNVERIFIED', '请先核实当前账号和 BM');
      }
    }
    const handler = handlers[operation];
    if (!handler) return failure('CONTRACT_UNCONFIGURED', '契约未配置');
    const onAuthFailure = () => sessionProvider.invalidate(currentUserId);
    try {
      const result = await handler({ input, context, contract, signal, onAuthFailure });
      const changed = await identityError(signal);
      if (changed) return changed;
      if (!result.ok) {
        if (!result.diagnostic) logLiveWarning(operation, { stage: 'operation-failed' });
        if (globalStops.has(result.code) && result.code !== 'RATE_LIMITED') {
          verificationAttempt++;
          verifiedIdentity = null;
          onAuthFailure();
        }
        return result;
      }
      if (operation === 'verifyIdentity') verifiedIdentity = {
        accountId:currentUserId, revision:binding.revision, bmId:result.data.bmId, role:result.data.role
      };
      return result;
    } catch (error) {
      const changed = await identityError(signal);
      if (changed) return changed;
      logLiveWarning(operation, { stage: 'operation-exception' });
      if (error?.failure) return error.failure;
      throw error;
    }
  };
}
