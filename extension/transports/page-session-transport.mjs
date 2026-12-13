import { PAGE_SESSION_OPERATIONS, READ_ONLY_OPERATIONS, RETIRED_DOC_IDS, failure } from '../contract-adapter.mjs';
import { logLiveWarning, recordDiagnostic } from '../session-diagnostics.mjs';
import { computeJazoest } from '../session-provider.mjs';
import { encryptPasswordEnvelope } from './password-envelope.mjs';
import { extractTwoStepChallengePayload } from './two-step-verification.mjs';
import { createPageAdminRemovalTransport } from './page-admin-removal-transport.mjs';
import {
  ADS_GRAPH_ORIGIN,
  BIZ_GRAPHQL_URL,
  DIAGNOSTIC_META_CODES,
  GLOBAL_STOP_CODES,
  SECURITY_REAUTH_CODE,
  assertFiveWayAssetIdentity,
  classifyMetaError,
  detectAuthPageIssue,
  hasReauthChallenge,
  httpStop,
  isFailureRecorded,
  isNumericId,
  isServerConfirmedNotApplied,
  markFailureRecorded,
  normalizePageInfo,
  normalizeTransportFailure,
  parseJsonBody,
  pickPriorityMetaError
} from './session-base.mjs';

export const WWW_ORIGIN = 'https://www.facebook.com';
export const WWW_GRAPHQL_URL = `${WWW_ORIGIN}/api/graphql/`;
export const PAGE_PROFILE_ACCESS_URL = `${WWW_ORIGIN}/settings/?tab=profile_access`;

const PERSONAL_SCOPE_ID = 'PERSONAL';

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function cleanString(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed && trimmed !== 'undefined' ? trimmed : '';
}

function sameOriginUrl(target, expectedOrigin) {
  try {
    const parsed = new URL(String(target), expectedOrigin);
    if (parsed.protocol === 'https:' && parsed.origin === expectedOrigin) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function hasPagePermissionsActorShape(node) {
  if (!isPlainObject(node)) return false;
  return (
    Object.hasOwn(node, 'core_app_direct_admins_and_invites') ||
    Object.hasOwn(node, 'core_app_admins_for_additional_profile') ||
    Object.hasOwn(node, 'profile_business_id') ||
    isPlainObject(node.delegate_page)
  );
}

function findViewerActorContainer(root) {
  if (!root || typeof root !== 'object') return null;
  const queue = [root];
  const visited = new Set();
  while (queue.length > 0) {
    const curr = queue.shift();
    if (!curr || typeof curr !== 'object' || visited.has(curr)) continue;
    visited.add(curr);
    if (!Array.isArray(curr) && isPlainObject(curr.viewer) && hasPagePermissionsActorShape(curr.viewer.actor)) {
      return curr.viewer.actor;
    }
    if (Array.isArray(curr)) {
      for (const item of curr) {
        if (item && typeof item === 'object') queue.push(item);
      }
    } else {
      for (const value of Object.values(curr)) {
        if (value && typeof value === 'object') queue.push(value);
      }
    }
  }
  return null;
}

function extractBalancedActorFromText(text, anchorIndex) {
  for (let i = anchorIndex; i >= 0; i--) {
    if (text[i] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const slice = text.slice(i, j + 1);
          try {
            const parsed = JSON.parse(slice);
            const found = findViewerActorContainer(parsed);
            if (found) return found;
          } catch {
            // Try outer enclosing brace.
          }
          break;
        }
      }
    }
  }
  return null;
}

/**
 * Extract DSH-3 Relay SSR preload `result.data.viewer.actor` from `tab=profile_access` HTML/JSON.
 */
export function extractPageAdminPermissionsPreload(html) {
  if (typeof html !== 'string' || !html) return null;
  const trimmed = html.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('for')) {
    try {
      const found = findViewerActorContainer(parseJsonBody(trimmed));
      if (found) return found;
    } catch {
      // Fall through to script scanning.
    }
  }

  const anchors = ['core_app_direct_admins_and_invites', 'core_app_admins_for_additional_profile', 'profile_business_id'];
  const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let scriptMatch;
  while ((scriptMatch = scriptRe.exec(html)) !== null) {
    const content = scriptMatch[1];
    if (!anchors.some(anchor => content.includes(anchor))) continue;
    const directTrim = content.trim();
    if (directTrim.startsWith('{') || directTrim.startsWith('[')) {
      try {
        const found = findViewerActorContainer(JSON.parse(directTrim));
        if (found) return found;
      } catch {
        // Fall through to balanced object extraction.
      }
    }
    for (const anchor of anchors) {
      const idx = content.indexOf(anchor);
      if (idx >= 0) {
        const found = extractBalancedActorFromText(content, idx);
        if (found) return found;
      }
    }
  }

  for (const anchor of anchors) {
    const idx = html.indexOf(anchor);
    if (idx >= 0) {
      const found = extractBalancedActorFromText(html, idx);
      if (found) return found;
    }
  }
  return null;
}

function normalizePageListRow(row) {
  if (!isPlainObject(row)) return null;
  const pageInternalId = isNumericId(row.id) ? row.id : null;
  if (!pageInternalId) return null;
  const profileId = isNumericId(row.additional_profile_id) ? row.additional_profile_id : null;
  const ownerBmId = isNumericId(row.business?.id) ? row.business.id : null;
  const ownerBmName = cleanString(row.business?.name);
  const tasks = Array.isArray(row.tasks)
    ? row.tasks.filter(task => typeof task === 'string' && task.trim()).map(task => task.trim())
    : [];
  const isPublished = typeof row.is_published === 'boolean' ? row.is_published : null;
  const canPost = typeof row.can_post === 'boolean' ? row.can_post : null;
  const isPermanentlyClosed = typeof row.is_permanently_closed === 'boolean' ? row.is_permanently_closed : null;

  let adsEligibility = null;
  let adsEligibilityReason = '';
  const rawEligibility = cleanString(row.ads_eligibility);
  const hasAdvertiseTask = tasks.includes('ADVERTISE') || tasks.includes('PROFILE_PLUS_ADVERTISE');
  if (rawEligibility === 'eligible' || rawEligibility === 'restricted') {
    adsEligibility = rawEligibility;
  } else if (isPermanentlyClosed === true) {
    adsEligibility = 'restricted';
    adsEligibilityReason = '主页已永久关闭';
  } else if (isPublished === false) {
    adsEligibility = 'unpublished';
    adsEligibilityReason = '主页未发布';
  } else if (tasks.length > 0 && !hasAdvertiseTask) {
    adsEligibility = 'no-ad-permission';
    adsEligibilityReason = '当前账号对该主页缺少广告投放权限（ADVERTISE / PROFILE_PLUS_ADVERTISE）';
  }

  // Allowlist-only projection: `access_token` is stripped immediately and never retained.
  return {
    pageInternalId,
    profileId,
    name: cleanString(row.name),
    category: cleanString(row.category),
    ownerBmId,
    ownerBmName,
    tasks,
    isPublished,
    verificationStatus: cleanString(row.verification_status) || null,
    canPost,
    isPermanentlyClosed,
    adsEligibility,
    adsEligibilityReason,
    assetType: 'page'
  };
}

function normalizeAdminNode(edge, source) {
  const node = isPlainObject(edge?.node) ? edge.node : isPlainObject(edge) ? edge : null;
  if (!node) return null;

  const typename = cleanString(node.__typename);
  const inviteMarker = cleanString(node.__isProfileAdminInvite);
  if (
    typename === 'ProfileCoreAppAdminInvite' ||
    typename === 'ProfileLimitedAccessRoleAdminInvite' ||
    inviteMarker === 'ProfileCoreAppAdminInvite' ||
    inviteMarker === 'ProfileLimitedAccessRoleAdminInvite'
  ) {
    return null;
  }

  const user = isPlainObject(node.user) ? node.user : null;
  const adminProfile = isPlainObject(node.admin_profile) ? node.admin_profile : null;
  const targetProfile = isPlainObject(node.target_profile) ? node.target_profile : null;

  const id =
    cleanString(node.admin_or_invitee_id) ||
    cleanString(user?.id) ||
    cleanString(adminProfile?.id) ||
    cleanString(node.id);
  if (!id) return null;

  const permissions = Array.isArray(node.permissions)
    ? node.permissions.filter(p => typeof p === 'string' && p.trim()).map(p => p.trim())
    : [];

  return {
    id,
    adminOrInviteeId: cleanString(node.admin_or_invitee_id) || null,
    userId: cleanString(user?.id) || null,
    name: cleanString(user?.name) || cleanString(adminProfile?.name) || cleanString(node.name),
    typename: cleanString(node.__typename) || null,
    adminType: cleanString(node.admin_type) || null,
    permissions,
    isVisibleAdmin: typeof node.is_visible_admin === 'boolean' ? node.is_visible_admin : null,
    isCurrentViewer: typeof node.is_current_viewer === 'boolean' ? node.is_current_viewer : null,
    isPendingRemoval: Boolean(node.is_pending_removal),
    canModifyAccessLevel: typeof node.can_modify_access_level === 'boolean' ? node.can_modify_access_level : null,
    canViewerRemoveAdmin: typeof node.can_viewer_remove_admin === 'boolean' ? node.can_viewer_remove_admin : null,
    isMmaAdminUser: typeof node.is_mma_admin_user === 'boolean' ? node.is_mma_admin_user : null,
    targetProfileId: cleanString(targetProfile?.id) || null,
    cursor: cleanString(edge?.cursor) || cleanString(node.cursor) || null,
    sources: [source]
  };
}

function mergeAdminLists(directEdges, additionalEdges) {
  const byId = new Map();

  const mergeOne = (edge, source) => {
    const item = normalizeAdminNode(edge, source);
    if (!item) return;
    const existing = byId.get(item.id);
    if (!existing) {
      byId.set(item.id, item);
      return;
    }
    if (!existing.sources.includes(source)) existing.sources.push(source);
    if (!existing.adminOrInviteeId && item.adminOrInviteeId) existing.adminOrInviteeId = item.adminOrInviteeId;
    if (!existing.userId && item.userId) existing.userId = item.userId;
    if (!existing.name && item.name) existing.name = item.name;
    if (!existing.adminType && item.adminType) existing.adminType = item.adminType;
    if (existing.permissions.length === 0 && item.permissions.length > 0) existing.permissions = item.permissions;
    if (existing.isVisibleAdmin === null && item.isVisibleAdmin !== null) existing.isVisibleAdmin = item.isVisibleAdmin;
    if (existing.isCurrentViewer === null && item.isCurrentViewer !== null) existing.isCurrentViewer = item.isCurrentViewer;
    if (!existing.isPendingRemoval && item.isPendingRemoval) existing.isPendingRemoval = true;
    if (existing.canModifyAccessLevel === null && item.canModifyAccessLevel !== null) {
      existing.canModifyAccessLevel = item.canModifyAccessLevel;
    }
    if (existing.canViewerRemoveAdmin === null && item.canViewerRemoveAdmin !== null) {
      existing.canViewerRemoveAdmin = item.canViewerRemoveAdmin;
    }
    if (existing.isMmaAdminUser === null && item.isMmaAdminUser !== null) existing.isMmaAdminUser = item.isMmaAdminUser;
    if (!existing.targetProfileId && item.targetProfileId) existing.targetProfileId = item.targetProfileId;
    if (!existing.cursor && item.cursor) existing.cursor = item.cursor;
  };

  for (const edge of directEdges) mergeOne(edge, 'core_app_direct_admins_and_invites');
  for (const edge of additionalEdges) mergeOne(edge, 'core_app_admins_for_additional_profile');
  return [...byId.values()];
}

function normalizeOutgoingInvite(raw, containerName) {
  if (!isPlainObject(raw)) return null;
  const node = isPlainObject(raw.node) ? raw.node : raw;
  const adminProfile = isPlainObject(node.admin_profile) ? node.admin_profile : null;
  const invitee = adminProfile ?? (isPlainObject(node.invitee) ? node.invitee : (isPlainObject(node.user) ? node.user : null));
  // Never fallback inviteId to admin_or_invitee_id or admin_profile.id.
  const inviteId =
    cleanString(node.profile_admin_invite_id) ||
    cleanString(node.id) ||
    cleanString(node.invite_id) ||
    null;
  return {
    inviteId,
    cancellable: Boolean(inviteId),
    container: containerName,
    inviteeId: cleanString(adminProfile?.id) || cleanString(node.invitee_id) || cleanString(invitee?.id) || cleanString(node.admin_or_invitee_id) || null,
    inviteeName: cleanString(adminProfile?.name) || cleanString(invitee?.name) || cleanString(node.invitee_name) || cleanString(node.name),
    adminType: cleanString(node.admin_type) || null,
    daysUntilExpiration: Number.isSafeInteger(node.days_until_expiration) ? node.days_until_expiration : null,
    permissions: Array.isArray(node.permissions)
      ? node.permissions.filter(p => typeof p === 'string' && p.trim())
      : [],
    status: cleanString(node.status) || 'PENDING'
  };
}

function normalizeBusinessSummary(raw) {
  if (!isPlainObject(raw)) return null;
  const id = isNumericId(raw.id) ? raw.id : null;
  if (!id) return null;
  return {
    id,
    name: cleanString(raw.name)
  };
}

function findNestedReauthError(node, visited = new Set()) {
  if (!node || typeof node !== 'object' || visited.has(node)) return null;
  visited.add(node);
  if (!Array.isArray(node)) {
    if (node.code === SECURITY_REAUTH_CODE || node.error_code === SECURITY_REAUTH_CODE || hasReauthChallenge(node)) {
      return {
        code: Number.isSafeInteger(node.code)
          ? node.code
          : (Number.isSafeInteger(node.error_code) ? node.error_code : SECURITY_REAUTH_CODE),
        error_subcode: node.error_subcode,
        challenge_type: node.challenge_type ?? node.error_data?.challenge_type ?? node.extensions?.challenge_type,
        ...(node.description !== undefined ? { description: node.description } : {}),
        ...(node.description_raw !== undefined ? { description_raw: node.description_raw } : {}),
        ...(node.error_data !== undefined ? { error_data: node.error_data } : {}),
        ...(node.extensions !== undefined ? { extensions: node.extensions } : {}),
        ...(node.encrypted_context !== undefined ? { encrypted_context: node.encrypted_context } : {}),
        ...(node.sensitive_action !== undefined ? { sensitive_action: node.sensitive_action } : {}),
        ...(node.account_id !== undefined ? { account_id: node.account_id } : {})
      };
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') {
        const hit = findNestedReauthError(value, visited);
        if (hit) return hit;
      }
    }
    return null;
  }
  for (const item of node) {
    if (item && typeof item === 'object') {
      const hit = findNestedReauthError(item, visited);
      if (hit) return hit;
    }
  }
  return null;
}

function findPayloadField(root, keyName) {
  if (!root || typeof root !== 'object') return undefined;
  const queue = [root];
  const visited = new Set();
  while (queue.length > 0) {
    const curr = queue.shift();
    if (!curr || typeof curr !== 'object' || visited.has(curr)) continue;
    visited.add(curr);
    if (!Array.isArray(curr)) {
      if (Object.hasOwn(curr, keyName) && curr[keyName] !== undefined) {
        return curr[keyName];
      }
      for (const value of Object.values(curr)) {
        if (value && typeof value === 'object') queue.push(value);
      }
    } else {
      for (const item of curr) {
        if (item && typeof item === 'object') queue.push(item);
      }
    }
  }
  return undefined;
}

/**
 * Create the Page domain browser-session transport.
 * All handlers catch internal errors and normalize failures via normalizeTransportFailure.
 */
export function createPageSessionTransport({
  sessionProvider,
  fetchImpl = globalThis.fetch,
  encryptPassword = encryptPasswordEnvelope,
  challengeVault = null
} = {}) {
  if (!sessionProvider) throw new Error('sessionProvider is required');

  let wwwReqSeq = 0;
  let mutationSeq = 0;
  const nextMutationId = () => String(++mutationSeq);
  const revision = () => sessionProvider.getSessionRevision?.() ?? 0;

  let activeProfileState = { accountId: null, revision: null, profileId: null };
  let dtsgNeedsRefresh = false;

  function syncSessionState(accountId, rev) {
    if (activeProfileState.accountId !== accountId || activeProfileState.revision !== rev) {
      activeProfileState = { accountId, revision: rev, profileId: null };
      dtsgNeedsRefresh = false;
    }
  }

  async function resolveCurrentActorId(accountId, rev) {
    syncSessionState(accountId, rev);
    if (typeof sessionProvider.getActiveProfileId === 'function') {
      try {
        const cookieProfileId = await sessionProvider.getActiveProfileId();
        if (isNumericId(cookieProfileId) && cookieProfileId !== accountId) {
          return cookieProfileId;
        }
      } catch {
        // Fall through to in-memory active profile state or personal accountId.
      }
    }
    if (isNumericId(activeProfileState.profileId) && activeProfileState.profileId !== accountId) {
      return activeProfileState.profileId;
    }
    return accountId;
  }

  async function readMetaJsonResponse(response, contract, operation, onAuthFailure, challengeMeta = null) {
    function report(stage, issue, error) {
      const diagnostic = { operation, stage, status: response?.status ?? 0 };
      const code = error?.code;
      const subcode = error?.error_subcode;
      const pair = Number.isSafeInteger(code) && Number.isSafeInteger(subcode) && `${code}.${subcode}`;
      if (
        Number.isSafeInteger(code) &&
        (DIAGNOSTIC_META_CODES.has(code) || contract?.errors?.[code] || (pair && contract?.errors?.[pair]))
      ) {
        diagnostic.code = code;
        if ((code === 190 && subcode === 459) || (pair && contract?.errors?.[pair])) {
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

    const stop = httpStop(response, onAuthFailure);
    if (stop) return report('http', stop);

    const uncertain = () => (contract?.method === 'POST' || contract?.method === 'DELETE')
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

    const rawErrors = [
      body?.error,
      ...(Array.isArray(body?.errors) ? body.errors : []),
      ...(Array.isArray(body?.data?.errors) ? body.data.errors : [])
    ]
      .filter(err => {
        if (err === undefined || err === null || err === false || err === 0 || err === '') return false;
        if (typeof err === 'number') return Number.isSafeInteger(err);
        return true;
      })
      .map(err => {
        if (typeof err === 'number' && Number.isSafeInteger(err)) return { code: err };
        if (err && typeof err === 'object' && err.code === undefined && err.error_code !== undefined) {
          return { ...err, code: err.error_code };
        }
        return err;
      });

    const nestedReauth = rawErrors.length === 0 ? findNestedReauthError(body) : null;
    if (nestedReauth) rawErrors.push(nestedReauth);

    const priorityError = pickPriorityMetaError(rawErrors);
    if (priorityError) {
      const classified = classifyMetaError(response, priorityError, contract, onAuthFailure);
      if (
        classified.code === 'SECURITY_CHALLENGE' &&
        (priorityError.code === SECURITY_REAUTH_CODE || hasReauthChallenge(priorityError)) &&
        challengeVault &&
        challengeMeta?.bound?.accountId
      ) {
        const extracted = extractTwoStepChallengePayload(priorityError, body);
        if (extracted?.encryptedContext) {
          const registered = challengeVault.registerChallenge({
            accountId: challengeMeta.bound.accountId,
            revision: challengeMeta.bound.revision,
            scopeId: challengeMeta.context?.bmId || PERSONAL_SCOPE_ID,
            origin: challengeMeta.origin === 'biz' ? 'biz' : 'www',
            actorId: challengeMeta.actorId ?? null,
            bmId: challengeMeta.bmId ?? null,
            encryptedContext: extracted.encryptedContext,
            sensitiveAction: extracted.sensitiveAction,
            serverConfirmedNotApplied: isServerConfirmedNotApplied(body)
          });
          if (registered) {
            classified.challenge = registered;
          }
        }
      }
      return report('response', classified, priorityError);
    }
    if (!response.ok) return report('http', uncertain());
    if (body?.extensions?.is_final === false) {
      const isWrite = !READ_ONLY_OPERATIONS.has(operation) && (contract?.method === 'POST' || contract?.method === 'DELETE');
      return report(
        'non-final',
        isWrite
          ? failure('RESULT_UNKNOWN', '响应未达到终态，提交结果待核验')
          : failure('READ_FAILED', '响应分片未完整，请重试')
      );
    }
    return { ok: true, data: body };
  }

  async function resolveToken(contract, signal) {
    const getByKind = kind => {
      if (kind === 'EAAI') {
        return sessionProvider.getWebSession({ signal }).then(r => (r.ok ? { ok: true, data: r.data.eaai } : r));
      }
      if (kind === 'EAAB') return sessionProvider.getEaabToken({ signal });
      return Promise.resolve(failure('AUTH_MISSING', '缺少支持的会话令牌类型'));
    };

    const kinds = [
      contract?.token || 'EAAI',
      ...(Array.isArray(contract?.fallbackTokens)
        ? contract.fallbackTokens
        : contract?.fallbackToken ? [contract.fallbackToken] : ['EAAB'])
    ].filter(Boolean);

    const seen = new Set();
    let lastError = failure('AUTH_MISSING', '缺少支持的会话令牌类型');
    for (const kind of kinds) {
      if (seen.has(kind)) continue;
      seen.add(kind);
      const res = await getByKind(kind);
      if (res.ok) return res;
      lastError = res;
      if (res.code !== 'AUTH_MISSING') return res;
    }
    return lastError;
  }

  async function verifyScopeAndGate({ signal, beforeSend, bound, context }) {
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    const currentUserId = await sessionProvider.getCurrentUserId();
    if (!isNumericId(currentUserId)) {
      return failure('LOGIN_REQUIRED', '未检测到当前浏览器的 Facebook 登录会话');
    }
    if (
      context?.mode !== 'live' ||
      context?.accountId !== currentUserId ||
      currentUserId !== bound.accountId ||
      revision() !== bound.revision
    ) {
      return failure('IDENTITY_UNVERIFIED', '当前账号或操作环境已变更，请重新核验');
    }
    if (context?.bmId !== PERSONAL_SCOPE_ID) {
      return failure('SCOPE_DENIED', '当前操作需要个人主页作用域（PERSONAL）');
    }
    const stop = beforeSend?.({ accountId: currentUserId, bmId: PERSONAL_SCOPE_ID });
    if (stop) return stop;
    return { ok: true, accountId: currentUserId };
  }

  async function callAdsGraph({
    apiVersion = 'v18.0',
    path,
    method = 'GET',
    params = {},
    token,
    signal,
    contract,
    onAuthFailure,
    operation,
    context,
    beforeSend,
    bound
  }) {
    const gate = await verifyScopeAndGate({ signal, beforeSend, bound, context });
    if (!gate.ok) return gate;

    const url = new URL([apiVersion, ...path].join('/'), ADS_GRAPH_ORIGIN);
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        body.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
      }
    }
    if (method === 'GET') body.set('method', 'get');
    else if (method === 'DELETE') body.set('method', 'delete');
    body.set('suppress_http_code', '1');
    body.set('locale', 'en_US');
    body.set('access_token', token);

    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body,
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      signal
    });
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    return readMetaJsonResponse(response, contract, operation, onAuthFailure, {
      bound,
      context,
      origin: 'www',
      actorId: gate.accountId
    });
  }

  async function callBizGraphql({
    friendlyName,
    docId,
    variables,
    bmId,
    priority,
    signal,
    contract,
    onAuthFailure,
    operation,
    context,
    beforeSend,
    bound
  }) {
    const cleanName = cleanString(friendlyName);
    const cleanDoc = cleanString(docId);
    if (!cleanName || !isNumericId(cleanDoc) || RETIRED_DOC_IDS.has(cleanDoc)) {
      return failure('CONTRACT_UNCONFIGURED', '缺少有效的 GraphQL 契约配置');
    }

    const preGate = await verifyScopeAndGate({ signal, beforeSend, bound, context });
    if (!preGate.ok) return preGate;

    syncSessionState(bound?.accountId ?? null, bound?.revision ?? null);
    const dtsgRes = typeof sessionProvider.getDtsgTokens === 'function'
      ? await sessionProvider.getDtsgTokens({ ...(isNumericId(bmId) ? { bmId } : {}), signal })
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

    const gate = await verifyScopeAndGate({ signal, beforeSend, bound, context });
    if (!gate.ok) return gate;

    const body = new URLSearchParams();
    body.set('av', gate.accountId);
    body.set('__user', gate.accountId);
    body.set('__a', '1');
    body.set('__req', (++wwwReqSeq).toString(36));
    body.set('__comet_req', '1');
    body.set('server_timestamps', 'true');
    if (isNumericId(bmId)) body.set('__bid', bmId);
    body.set('fb_dtsg', validDtsg);
    body.set('lsd', validLsd);
    body.set('jazoest', computeJazoest(validDtsg));
    body.set('fb_api_caller_class', 'RelayModern');
    body.set('fb_api_req_friendly_name', cleanName);
    body.set('doc_id', cleanDoc);
    if (variables !== undefined) body.set('variables', JSON.stringify(variables));

    const fetchInit = {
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
    };
    if (priority === 'low' || priority === 'high' || priority === 'auto') {
      fetchInit.priority = priority;
    }
    let response;
    try {
      response = await fetchImpl(BIZ_GRAPHQL_URL, fetchInit);
    } catch (error) {
      if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
      return normalizeTransportFailure({
        operation,
        stage: 'network-exception',
        method: 'POST',
        error
      });
    }
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    return readMetaJsonResponse(response, contract, operation, onAuthFailure, {
      bound,
      context,
      origin: 'biz',
      actorId: gate.accountId,
      bmId
    });
  }

  async function callWwwGraphql({
    friendlyName,
    docId,
    variables,
    av,
    user,
    forceRefreshDtsg = false,
    signal,
    contract,
    onAuthFailure,
    operation,
    context,
    beforeSend,
    bound
  }) {
    const cleanName = cleanString(friendlyName);
    const cleanDoc = cleanString(docId);
    if (!cleanName || !isNumericId(cleanDoc) || RETIRED_DOC_IDS.has(cleanDoc)) {
      return failure('CONTRACT_UNCONFIGURED', '缺少有效的 GraphQL 契约配置');
    }

    const preGate = await verifyScopeAndGate({ signal, beforeSend, bound, context });
    if (!preGate.ok) return preGate;

    syncSessionState(bound?.accountId ?? null, bound?.revision ?? null);
    const shouldForceRefresh = Boolean(forceRefreshDtsg || dtsgNeedsRefresh);

    const dtsgRes = typeof sessionProvider.getDtsgTokens === 'function'
      ? await sessionProvider.getDtsgTokens({ signal, forceRefresh: shouldForceRefresh })
      : await sessionProvider.getWebSession({ signal, forceRefresh: shouldForceRefresh });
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

    const gate = await verifyScopeAndGate({ signal, beforeSend, bound, context });
    if (!gate.ok) return gate;
    if (dtsgNeedsRefresh) dtsgNeedsRefresh = false;

    const targetPath = contract?.path?.length ? `/${contract.path.join('/')}/` : '/api/graphql/';
    const targetUrl = new URL(targetPath, WWW_ORIGIN);
    const actorAv = isNumericId(av) ? av : gate.accountId;
    const actorUser = isNumericId(user) ? user : actorAv;

    const body = new URLSearchParams();
    body.set('av', actorAv);
    body.set('__user', actorUser);
    body.set('__a', '1');
    body.set('__req', (++wwwReqSeq).toString(36));
    body.set('__comet_req', '15');
    body.set('server_timestamps', 'true');
    body.set('fb_dtsg', validDtsg);
    body.set('lsd', validLsd);
    body.set('jazoest', computeJazoest(validDtsg));
    body.set('fb_api_caller_class', 'RelayModern');
    body.set('fb_api_req_friendly_name', cleanName);
    body.set('doc_id', cleanDoc);
    if (variables !== undefined) body.set('variables', JSON.stringify(variables));

    const response = await fetchImpl(targetUrl, {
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
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    return readMetaJsonResponse(response, contract, operation, onAuthFailure, {
      bound,
      context,
      origin: 'www',
      actorId: actorAv
    });
  }

  async function handleListPages({ input, context, contract, signal, beforeSend, onProgress, onAuthFailure, bound }) {
    let pageFilter = null;
    if (input?.pageIds !== undefined) {
      if (!Array.isArray(input.pageIds) || !input.pageIds.every(isNumericId)) {
        return failure('INVALID_INPUT', '主页 ID 过滤列表无效');
      }
      pageFilter = new Set(input.pageIds);
    }
    let bmFilter = null;
    if (input?.bmIds !== undefined) {
      if (!Array.isArray(input.bmIds) || !input.bmIds.every(isNumericId)) {
        return failure('INVALID_INPUT', 'BM ID 过滤列表无效');
      }
      bmFilter = new Set(input.bmIds);
    }

    const tokenRes = await resolveToken(contract, signal);
    if (!tokenRes.ok) return tokenRes;

    const pages = [];
    const seenIds = new Set();
    const seenCursors = new Set();
    let after;
    let lastEndCursor = null;
    let pageCount = 0;

    for (;;) {
      const res = await callAdsGraph({
        apiVersion: contract?.apiVersion || 'v18.0',
        path: contract?.path?.length ? contract.path : ['me', 'accounts'],
        method: 'GET',
        params: {
          fields: 'id,name,additional_profile_id,category,tasks,is_published,verification_status,can_post,is_permanently_closed,business{id,name}',
          limit: '100',
          ...(after ? { after } : {})
        },
        token: tokenRes.data,
        signal,
        contract,
        onAuthFailure,
        operation: 'listPages',
        context,
        beforeSend,
        bound
      });
      if (!res.ok) return res;
      if (!Array.isArray(res.data?.data)) {
        return normalizeTransportFailure({
          operation: 'listPages',
          stage: 'invalid-response',
          code: 'READ_FAILED',
          message: '读取公共主页列表失败 · 响应缺少数据清单'
        });
      }

      pageCount += 1;
      for (const rawRow of res.data.data) {
        const normalized = normalizePageListRow(rawRow);
        if (!normalized || seenIds.has(normalized.pageInternalId)) continue;
        seenIds.add(normalized.pageInternalId);
        pages.push(normalized);
      }

      const pageInfo = normalizePageInfo(res.data, { seenCursors });
      if (pageInfo.has_next_page === undefined) {
        return normalizeTransportFailure({
          operation: 'listPages',
          stage: 'invalid-paging',
          code: 'READ_FAILED',
          message: '读取公共主页列表失败 · 分页信息不完整或游标重复'
        });
      }
      try {
        onProgress?.({
          completed: pageCount,
          total: null,
          itemCount: pages.length,
          hasNextPage: pageInfo.has_next_page === true
        });
      } catch {
        // Ignore non-fatal progress callback errors.
      }
      lastEndCursor = pageInfo.end_cursor;
      if (pageInfo.has_next_page !== true) break;
      seenCursors.add(pageInfo.end_cursor);
      after = pageInfo.end_cursor;
    }

    const filtered = pages.filter(page => {
      if (pageFilter && !pageFilter.has(page.pageInternalId) && (!page.profileId || !pageFilter.has(page.profileId))) {
        return false;
      }
      if (bmFilter && (!page.ownerBmId || !bmFilter.has(page.ownerBmId))) {
        return false;
      }
      return true;
    });

    return {
      ok: true,
      data: {
        items: filtered,
        totalBeforeFilter: pages.length,
        pageCount,
        page_info: { has_next_page: false, end_cursor: lastEndCursor },
        complete: true
      }
    };
  }

  function normalizeRestrictionInfo(info) {
    if (!isPlainObject(info)) return null;
    const status = cleanString(info.status) || null;
    const isRestricted = typeof info.is_restricted === 'boolean' ? info.is_restricted : null;
    if (isRestricted === null && !status) return null;
    return {
      isRestricted: Boolean(
        isRestricted === true ||
        status === 'VANILLA_RESTRICTED' ||
        status === 'APPEAL_TIMEOUT' ||
        status === 'APPEAL_REJECTED'
      ),
      status,
      restrictionDate: Number.isSafeInteger(info.restriction_date)
        ? info.restriction_date
        : (cleanString(info.restriction_date) || null),
      restrictionType: cleanString(info.restriction_type) || null
    };
  }

  function mergeRestrictionNodes(byPageId, nodes) {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      const pageId = isNumericId(node?.id) ? node.id : null;
      if (!pageId) continue;
      const parsed = normalizeRestrictionInfo(node?.advertising_restriction_info);
      if (!parsed) continue;
      const existing = byPageId[pageId];
      if (!existing || parsed.isRestricted || !existing.isRestricted) {
        if (!existing?.isRestricted || parsed.isRestricted) {
          byPageId[pageId] = parsed;
        }
      }
    }
  }

  async function handleReadPageAdsEligibility({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    let bmIds = [];
    if (input?.bmIds !== undefined) {
      if (!Array.isArray(input.bmIds) || !input.bmIds.every(isNumericId)) {
        return failure('INVALID_INPUT', 'BM ID 过滤列表无效');
      }
      bmIds = [...new Set(input.bmIds)];
    }
    let pageIdsByBm = null;
    if (input?.pageIdsByBm !== undefined) {
      if (!isPlainObject(input.pageIdsByBm)) {
        return failure('INVALID_INPUT', '按 BM 汇总的主页 ID 映射无效');
      }
      pageIdsByBm = new Map();
      for (const [bmKey, rawPageIds] of Object.entries(input.pageIdsByBm)) {
        if (!isNumericId(bmKey) || !Array.isArray(rawPageIds) || !rawPageIds.every(isNumericId)) {
          return failure('INVALID_INPUT', '按 BM 汇总的主页 ID 映射无效');
        }
        pageIdsByBm.set(bmKey, [...new Set(rawPageIds)]);
      }
    }

    const userQuery = contract?.graphqlQueries?.userPages ?? contract?.graphql;
    const bizQuery = contract?.graphqlQueries?.businessIssues;
    if (
      !cleanString(userQuery?.friendlyName) ||
      !isNumericId(cleanString(userQuery?.docId)) ||
      !cleanString(bizQuery?.friendlyName) ||
      !isNumericId(cleanString(bizQuery?.docId))
    ) {
      return failure('CONTRACT_UNCONFIGURED', '缺少有效的投放资格 GraphQL 契约配置');
    }

    const gate = await verifyScopeAndGate({ signal, beforeSend, bound, context });
    if (!gate.ok) return gate;

    const startTime = Number.isSafeInteger(input?.startTime)
      ? input.startTime
      : Math.floor(Date.now() / 1000) - 90 * 86400;
    const fetchPriority = input?.priority === 'high' || input?.priority === 'auto' ? input.priority : 'low';

    const byPageId = {};
    const partialFailures = [];
    let userPagesOk = false;

    const userRes = await callBizGraphql({
      friendlyName: userQuery.friendlyName,
      docId: userQuery.docId,
      variables: { assetOwnerId: gate.accountId },
      priority: fetchPriority,
      signal,
      contract,
      onAuthFailure,
      operation: 'readPageAdsEligibility',
      context,
      beforeSend,
      bound
    });
    if (!userRes.ok) {
      if (GLOBAL_STOP_CODES.has(userRes.code) || userRes.code === 'CONTRACT_UNCONFIGURED') return userRes;
      partialFailures.push({ scope: 'user', code: userRes.code || 'READ_FAILED', message: userRes.message || '读取个人投放资格失败' });
    } else {
      const userData = userRes.data?.data?.userData;
      if (isNumericId(userData?.id) && userData.id !== gate.accountId) {
        recordDiagnostic({
          operation: 'readPageAdsEligibility',
          stage: 'scope-mismatch',
          channel: 'browser-session',
          mode: 'live',
          errorCode: 'READ_FAILED',
          ok: false
        });
        partialFailures.push({ scope: 'user', code: 'READ_FAILED', message: '个人主页投放资格响应作用域不符' });
      } else {
        userPagesOk = true;
        const adminedPages = Array.isArray(userData?.pages_can_administer) ? userData.pages_can_administer : [];
        mergeRestrictionNodes(byPageId, adminedPages);
      }
    }

    const isBmFullyCovered = bmId => {
      if (!userPagesOk || !pageIdsByBm) return false;
      const expectedPageIds = pageIdsByBm.get(bmId);
      if (!Array.isArray(expectedPageIds) || expectedPageIds.length === 0) return false;
      return expectedPageIds.every(pageId => Object.hasOwn(byPageId, pageId));
    };
    const remainingBmIds = bmIds.filter(id => !isBmFullyCovered(id));
    if (remainingBmIds.length > 0) {
      const queue = [...remainingBmIds];
      const concurrency = Math.min(3, queue.length);
      let fatalStop = null;
      const runWorker = async () => {
        while (queue.length > 0 && !fatalStop) {
          if (signal?.aborted) {
            fatalStop = failure('IDENTITY_UNVERIFIED', '操作环境已切换');
            return;
          }
          const bmId = queue.shift();
          const bizRes = await callBizGraphql({
            friendlyName: bizQuery.friendlyName,
            docId: bizQuery.docId,
            variables: { assetOwnerId: bmId, startTime },
            bmId,
            priority: fetchPriority,
            signal,
            contract,
            onAuthFailure,
            operation: 'readPageAdsEligibility',
            context,
            beforeSend,
            bound
          });
          if (!bizRes.ok) {
            if (GLOBAL_STOP_CODES.has(bizRes.code) || bizRes.code === 'CONTRACT_UNCONFIGURED') {
              fatalStop = bizRes;
              return;
            }
            partialFailures.push({
              scope: 'business',
              bmId,
              code: bizRes.code || 'READ_FAILED',
              message: bizRes.message || '读取 BM 主页投放资格失败'
            });
            continue;
          }
          const assetOwnerData = bizRes.data?.data?.assetOwnerData;
          if (isNumericId(assetOwnerData?.id) && assetOwnerData.id !== bmId) {
            recordDiagnostic({
              operation: 'readPageAdsEligibility',
              stage: 'scope-mismatch',
              channel: 'browser-session',
              mode: 'live',
              errorCode: 'READ_FAILED',
              ok: false
            });
            partialFailures.push({
              scope: 'business',
              bmId,
              code: 'READ_FAILED',
              message: 'BM 主页投放资格响应作用域不符'
            });
            continue;
          }
          mergeRestrictionNodes(byPageId, assetOwnerData?.owned_pages?.nodes);
          mergeRestrictionNodes(byPageId, assetOwnerData?.client_pages?.nodes);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
      if (fatalStop) return fatalStop;
    }

    return {
      ok: true,
      data: {
        byPageId,
        partialFailures
      }
    };
  }

  async function handleReadPageAdminPermissions({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    if (input?.profileId !== undefined && input.profileId !== null && !isNumericId(input.profileId)) {
      return failure('INVALID_INPUT', '主页 Profile ID 无效');
    }
    if (input?.pageInternalId !== undefined && input.pageInternalId !== null && !isNumericId(input.pageInternalId)) {
      return failure('INVALID_INPUT', '主页内部编号无效');
    }

    const gate = await verifyScopeAndGate({ signal, beforeSend, bound, context });
    if (!gate.ok) return gate;

    const pathSegments = contract?.path?.length ? contract.path : ['settings'];
    const targetUrl = new URL(`/${pathSegments.join('/')}/`, WWW_ORIGIN);
    targetUrl.searchParams.set('tab', 'profile_access');
    if (isNumericId(input?.profileId)) {
      targetUrl.searchParams.set('profile_id', input.profileId);
    }

    const response = await fetchImpl(targetUrl, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'follow',
      signal
    });
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');

    const stop = httpStop(response, onAuthFailure);
    if (stop) return stop;

    if (response?.url && !sameOriginUrl(response.url, WWW_ORIGIN)) {
      const redirectedIssue = detectAuthPageIssue(response, '');
      if (redirectedIssue) {
        if (redirectedIssue.code !== 'RATE_LIMITED') onAuthFailure?.();
        return redirectedIssue;
      }
      return failure('IDENTITY_UNVERIFIED', '会话页面来源不匹配，请重新核验');
    }

    const text = await response.text();
    if (signal?.aborted || (await sessionProvider.getCurrentUserId()) !== gate.accountId) {
      return failure('IDENTITY_UNVERIFIED', '操作期间登录身份已变更，请重新核验');
    }
    const authIssue = detectAuthPageIssue(response, text);
    if (authIssue) {
      if (authIssue.code !== 'RATE_LIMITED') onAuthFailure?.();
      return authIssue;
    }
    if (!response.ok) {
      return normalizeTransportFailure({
        operation: 'readPageAdminPermissions',
        stage: 'http',
        status: response.status,
        code: 'READ_FAILED',
        message: '读取公共主页管理员权限失败'
      });
    }

    const actor = extractPageAdminPermissionsPreload(text);
    if (!actor) {
      return normalizeTransportFailure({
        operation: 'readPageAdminPermissions',
        stage: 'invalid-response',
        code: 'READ_FAILED',
        message: '读取公共主页管理员权限失败 · 未能解析服务端预载数据'
      });
    }

    const profileBusinessId = isNumericId(actor.profile_business_id) ? actor.profile_business_id : null;
    const delegatePage = isPlainObject(actor.delegate_page) ? actor.delegate_page : {};
    const delegatePageId = isNumericId(delegatePage.pageID) ? delegatePage.pageID : null;

    if (!profileBusinessId || !delegatePageId) {
      return normalizeTransportFailure({
        operation: 'readPageAdminPermissions',
        stage: 'dual-id-missing',
        code: 'READ_FAILED',
        message: '读取公共主页管理员权限失败 · 响应缺少双轨 ID（profile_business_id 或 delegate_page.pageID），已阻断'
      });
    }

    if (input?.profileId && input.profileId !== profileBusinessId) {
      return normalizeTransportFailure({
        operation: 'readPageAdminPermissions',
        stage: 'scope-mismatch',
        code: 'READ_FAILED',
        message: '读取公共主页管理员权限失败 · 返回的 Profile ID 与目标主页不符'
      });
    }
    if (input?.pageInternalId && delegatePageId && input.pageInternalId !== delegatePageId) {
      return normalizeTransportFailure({
        operation: 'readPageAdminPermissions',
        stage: 'scope-mismatch',
        code: 'READ_FAILED',
        message: '读取公共主页管理员权限失败 · 返回的内部主页 ID 与目标主页不符'
      });
    }

    const directConn = actor.core_app_direct_admins_and_invites;
    const additionalConn = actor.core_app_admins_for_additional_profile;
    const directEdges = Array.isArray(directConn?.edges) ? directConn.edges : [];
    const additionalEdges = Array.isArray(additionalConn?.edges) ? additionalConn.edges : [];
    const admins = mergeAdminLists(directEdges, additionalEdges);

    const outgoingDirect = Array.isArray(actor.outgoing_core_app_admin_invites)
      ? actor.outgoing_core_app_admin_invites
          .map(item => normalizeOutgoingInvite(item, 'outgoing_core_app_admin_invites'))
          .filter(Boolean)
      : [];
    const outgoingLimited = Array.isArray(actor.outgoing_limited_access_role_admin_invites)
      ? actor.outgoing_limited_access_role_admin_invites
          .map(item => normalizeOutgoingInvite(item, 'outgoing_limited_access_role_admin_invites'))
          .filter(Boolean)
      : [];
    const pendingInvites = [...outgoingDirect, ...outgoingLimited];

    const partnerBms = Array.isArray(delegatePage.agency_businesses_with_permitted_tasks)
      ? delegatePage.agency_businesses_with_permitted_tasks
          .map(entry => {
            const bm = normalizeBusinessSummary(entry?.business);
            if (!bm) return null;
            const permittedTaskNames = Array.isArray(entry.permitted_task_names)
              ? entry.permitted_task_names.filter(t => typeof t === 'string' && t.trim())
              : [];
            return { ...bm, permittedTaskNames };
          })
          .filter(Boolean)
      : [];

    const owningBusiness =
      normalizeBusinessSummary(actor.additional_profile_owning_business) ??
      normalizeBusinessSummary(delegatePage.owner_business) ??
      null;

    const fullControlConn = actor.full_control_users;
    const partialAccessConn = actor.partial_access_users;
    const pendingAgencyConn = delegatePage.pending_agency_business_requests;

    const pageInfoChecks = {
      core_app_direct_admins_and_invites: normalizePageInfo(directConn, { requirePageInfo: true }),
      full_control_users: normalizePageInfo(fullControlConn, { requirePageInfo: true }),
      partial_access_users: normalizePageInfo(partialAccessConn, { requirePageInfo: true }),
      pending_agency_business_requests: normalizePageInfo(pendingAgencyConn, { requirePageInfo: true })
    };

    const complete = Object.values(pageInfoChecks).every(info => info.has_next_page === false);
    if (!complete) {
      recordDiagnostic({
        operation: 'readPageAdminPermissions',
        stage: 'incomplete-paging',
        channel: 'browser-session',
        mode: 'live',
        errorCode: 'READ_FAILED',
        hasNextPage: Object.values(pageInfoChecks).some(info => info.has_next_page === true),
        itemCount: admins.length,
        ok: false
      });
    }

    return {
      ok: true,
      data: {
        actorId: cleanString(actor.id) || null,
        profileId: profileBusinessId,
        profile_business_id: profileBusinessId,
        pageInternalId: delegatePageId,
        delegatePageId,
        pageName: cleanString(delegatePage.pageName) || cleanString(actor.name),
        viewerRoleCategory: cleanString(actor.user_category_with_admins_or_limited_access_roles) || null,
        admins,
        pendingInvites,
        pendingAdminChange: actor.pending_admin_change ?? null,
        partnerBms,
        pendingAgencyRequestCount: Number.isSafeInteger(pendingAgencyConn?.count) ? pendingAgencyConn.count : 0,
        owningBusiness,
        pageInfos: pageInfoChecks,
        complete
      }
    };
  }

  async function handleResolvePageTargetUser({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const rawTarget = cleanString(input?.target) || cleanString(input?.uid) || cleanString(input?.url);
    if (!rawTarget) return failure('INVALID_INPUT', '请输入目标用户的链接或 UID');

    if (isNumericId(rawTarget) && contract?.strategy === 'local') {
      const gate = await verifyScopeAndGate({ signal, beforeSend, bound, context });
      if (!gate.ok) return gate;
      return { ok: true, data: { userId: rawTarget, name: cleanString(input?.name) } };
    }

    let res;
    if (contract?.strategy === 'graphql') {
      let activeProfileId = null;
      if (typeof sessionProvider.getActiveProfileId === 'function') {
        try {
          activeProfileId = await sessionProvider.getActiveProfileId();
        } catch {
          activeProfileId = null;
        }
      }
      const resolvedAv = isNumericId(activeProfileId) ? activeProfileId : undefined;
      res = await callWwwGraphql({
        friendlyName: contract.graphql?.friendlyName,
        docId: contract.graphql?.docId,
        variables: { search_term: rawTarget },
        av: resolvedAv,
        signal,
        contract,
        onAuthFailure,
        operation: 'resolvePageTargetUser',
        context,
        beforeSend,
        bound
      });
    } else if (contract?.strategy === 'graph') {
      const tokenRes = await resolveToken(contract, signal);
      if (!tokenRes.ok) return tokenRes;
      res = await callAdsGraph({
        apiVersion: contract.apiVersion || 'v18.0',
        path: contract.path?.length ? contract.path : [rawTarget],
        method: 'GET',
        params: { fields: 'id,name' },
        token: tokenRes.data,
        signal,
        contract,
        onAuthFailure,
        operation: 'resolvePageTargetUser',
        context,
        beforeSend,
        bound
      });
    } else {
      return failure('CONTRACT_UNCONFIGURED', '契约未配置');
    }

    if (!res.ok) return res;

    const isLiveSearch =
      contract?.graphql?.friendlyName === 'useProfilePlusAddPermissionsSearchDataSourceQuery' ||
      Array.isArray(res.data?.data?.profile_plus_user_search);

    if (isLiveSearch) {
      const list = res.data?.data?.profile_plus_user_search;
      if (!Array.isArray(list)) {
        return normalizeTransportFailure({
          operation: 'resolvePageTargetUser',
          stage: 'invalid-response',
          code: 'READ_FAILED',
          message: '未能解析目标用户的搜索结果清单'
        });
      }
      const uniqueById = new Map();
      for (const item of list) {
        const uid = cleanString(item?.user_id);
        if (!isNumericId(uid)) continue;
        if (!uniqueById.has(uid)) {
          uniqueById.set(uid, { userId: uid, name: cleanString(item?.name) });
        }
      }
      const explicitUid = cleanString(input?.uid);
      const expectedUid = isNumericId(explicitUid) ? explicitUid : (isNumericId(rawTarget) ? rawTarget : null);
      if (expectedUid) {
        const exact = uniqueById.get(expectedUid);
        if (!exact) {
          return normalizeTransportFailure({
            operation: 'resolvePageTargetUser',
            stage: 'uid-not-matched',
            code: 'READ_FAILED',
            message: '未能精确匹配目标用户的数字 UID'
          });
        }
        return { ok: true, data: exact };
      }
      if (uniqueById.size !== 1) {
        return normalizeTransportFailure({
          operation: 'resolvePageTargetUser',
          stage: uniqueById.size === 0 ? 'empty-search-result' : 'ambiguous-search-result',
          code: 'READ_FAILED',
          message: uniqueById.size === 0 ? '未检索到匹配的目标用户' : '检索到多个候选目标用户，请改用纯数字 UID 精确指定'
        });
      }
      return { ok: true, data: [...uniqueById.values()][0] };
    }

    const candidateId =
      (isNumericId(res.data?.id) ? res.data.id : null) ??
      (isNumericId(res.data?.data?.user?.id) ? res.data.data.user.id : null) ??
      (isNumericId(res.data?.data?.node?.id) ? res.data.data.node.id : null);
    if (!candidateId) {
      return normalizeTransportFailure({
        operation: 'resolvePageTargetUser',
        stage: 'missing-user-id',
        code: 'READ_FAILED',
        message: '未能解析目标用户的数字编号'
      });
    }
    const name =
      cleanString(res.data?.name) ||
      cleanString(res.data?.data?.user?.name) ||
      cleanString(res.data?.data?.node?.name);
    return { ok: true, data: { userId: candidateId, name } };
  }

  async function handleSwitchPageProfile({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const profileId = cleanString(input?.profileId);
    if (!isNumericId(profileId)) return failure('INVALID_INPUT', '缺少有效的主页 Profile ID');
    const restorePersonal = input?.restorePersonal === true;
    const boundAccountId = cleanString(bound?.accountId || context?.accountId);
    if (restorePersonal) {
      if (!isNumericId(boundAccountId) || profileId !== boundAccountId) {
        return failure('INVALID_INPUT', '切回个人主号仅允许目标为当前已核实的个人账号编号');
      }
    } else {
      const pageInternalId = cleanString(input?.pageInternalId);
      if (pageInternalId) {
        const identityCheck = assertFiveWayAssetIdentity({
          expected: {
            accountId: boundAccountId,
            bmId: context?.bmId || PERSONAL_SCOPE_ID,
            assetType: 'page',
            profileId,
            pageInternalId
          },
          observed: {
            accountId: boundAccountId,
            bmId: context?.bmId || PERSONAL_SCOPE_ID,
            assetType: 'page',
            profileId,
            pageInternalId
          },
          operation: 'switchPageProfile',
          channel: 'browser-session',
          mode: 'live'
        });
        if (!identityCheck.ok) return identityCheck;
      }
    }

    const actorBeforeSwitch = await resolveCurrentActorId(bound?.accountId || context?.accountId, bound?.revision);
    const res = await callWwwGraphql({
      friendlyName: contract?.graphql?.friendlyName,
      docId: contract?.graphql?.docId,
      variables: {
        profile_id: profileId
      },
      av: actorBeforeSwitch,
      user: actorBeforeSwitch,
      signal,
      contract,
      onAuthFailure,
      operation: 'switchPageProfile',
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    const applySwitchSuccess = () => {
      syncSessionState(bound?.accountId ?? null, bound?.revision ?? null);
      activeProfileState = {
        accountId: bound?.accountId ?? null,
        revision: bound?.revision ?? null,
        profileId: restorePersonal ? null : profileId
      };
      dtsgNeedsRefresh = true;
      return {
        ok: true,
        data: {
          profileId,
          switched: true,
          ...(restorePersonal ? { restoredPersonal: true } : {})
        }
      };
    };

    const dataRoot = res.data?.data;
    const isLiveSwitch =
      contract?.graphql?.friendlyName === 'CometProfileSwitchMutation' ||
      Object.hasOwn(dataRoot ?? {}, 'profile_switcher_comet_login');

    if (isLiveSwitch) {
      const switchedId = cleanString(dataRoot?.profile_switcher_comet_login?.id);
      if (switchedId === profileId) {
        return applySwitchSuccess();
      }
      return normalizeTransportFailure({
        operation: 'switchPageProfile',
        stage: 'missing-ack',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '切换公共主页身份回执不明确，结果待核验'
      });
    }

    const switchedFlag =
      findPayloadField(dataRoot, 'is_switched') ??
      findPayloadField(dataRoot, 'switched') ??
      findPayloadField(dataRoot, 'success');
    const switchedProfileId =
      findPayloadField(dataRoot, 'switched_profile_id') ??
      findPayloadField(dataRoot, 'actor_id');

    if (switchedFlag === true || (isNumericId(switchedProfileId) && switchedProfileId === profileId)) {
      return applySwitchSuccess();
    }
    if (switchedFlag === false) {
      return normalizeTransportFailure({
        operation: 'switchPageProfile',
        stage: 'rejected',
        method: 'POST',
        code: 'ITEM_FAILED',
        message: '切换公共主页身份失败'
      });
    }
    return normalizeTransportFailure({
      operation: 'switchPageProfile',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '切换公共主页身份回执不明确，结果待核验'
    });
  }

  async function handleReauthPagePassword({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const password = input?.password;
    if (typeof password !== 'string' || password.length === 0) {
      return failure('INVALID_INPUT', '请输入当前 Facebook 登录密码');
    }
    const profileId = cleanString(input?.profileId);
    const isLiveReauth =
      contract?.graphql?.friendlyName === 'ProfilePlusMarkReauthedMutation' ||
      Boolean(contract?.graphqlQueries?.reauthStep);
    if (isLiveReauth && !isNumericId(profileId)) {
      return failure('INVALID_INPUT', '缺少有效的主页 Profile ID');
    }

    const pageInternalId = cleanString(input?.pageInternalId);
    if (profileId && pageInternalId) {
      const identityCheck = assertFiveWayAssetIdentity({
        expected: {
          accountId: bound?.accountId || context?.accountId,
          bmId: context?.bmId || PERSONAL_SCOPE_ID,
          assetType: 'page',
          profileId,
          pageInternalId
        },
        observed: {
          accountId: bound?.accountId || context?.accountId,
          bmId: context?.bmId || PERSONAL_SCOPE_ID,
          assetType: 'page',
          profileId,
          pageInternalId
        },
        operation: 'reauthPagePassword',
        channel: 'browser-session',
        mode: 'live'
      });
      if (!identityCheck.ok) return identityCheck;
    }

    const reauthStep = contract?.graphqlQueries?.reauthStep;
    if (reauthStep) {
      const stepRes = await callWwwGraphql({
        friendlyName: reauthStep.friendlyName,
        docId: reauthStep.docId,
        variables: {},
        av: profileId,
        user: profileId,
        signal,
        contract: { ...contract, method: 'GET' },
        onAuthFailure,
        operation: 'reauthPagePassword',
        context,
        beforeSend,
        bound
      });
      if (!stepRes.ok) return stepRes;
    }

    const encrypted = await encryptPassword(password, { fetchImpl, signal });
    if (!encrypted.ok) {
      return normalizeTransportFailure({
        operation: 'reauthPagePassword',
        stage: 'encrypt-password',
        method: 'POST',
        failureResult: encrypted
      });
    }

    const actorId = isNumericId(profileId) ? profileId : undefined;
    const res = await callWwwGraphql({
      friendlyName: contract?.graphql?.friendlyName,
      docId: contract?.graphql?.docId,
      variables: {
        input: {
          password: { sensitive_string_value: encrypted.data.envelope },
          ...(actorId ? { actor_id: actorId } : {}),
          client_mutation_id: nextMutationId()
        }
      },
      av: actorId,
      user: actorId,
      signal,
      contract,
      onAuthFailure,
      operation: 'reauthPagePassword',
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    const dataRoot = res.data?.data;
    const reauthOk = (isLiveReauth || Object.hasOwn(dataRoot ?? {}, 'admin_management_mark_reauthed'))
      ? dataRoot?.admin_management_mark_reauthed?.reauth_is_successful
      : findPayloadField(dataRoot, 'reauth_is_successful');
    if (reauthOk === true) {
      return { ok: true, data: { reauthIsSuccessful: true, profileId: profileId || null } };
    }
    if (reauthOk === false) {
      return normalizeTransportFailure({
        operation: 'reauthPagePassword',
        stage: 'reauth-rejected',
        method: 'POST',
        code: 'REAUTH_FAILED',
        message: '登录密码校验未通过，请确认密码后重试'
      });
    }
    return normalizeTransportFailure({
      operation: 'reauthPagePassword',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '密码重验回执不明确，结果待核验'
    });
  }

  async function handleInvitePagePersonalAdmin({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const targetUserId = cleanString(input?.targetUserId) || cleanString(input?.userId);
    const profileId = cleanString(input?.profileId);
    if (!isNumericId(targetUserId) || !isNumericId(profileId)) {
      return failure('INVALID_INPUT', '受权用户或主页 Profile ID 无效');
    }
    if (input?.grantFullControl === false) {
      return failure('INVALID_INPUT', '当前仅支持默认全部管理权限（FULL_CONTROL）');
    }
    if (input?.permissions !== undefined) {
      if (
        !Array.isArray(input.permissions) ||
        input.permissions.length !== 1 ||
        input.permissions[0] !== 'FULL_CONTROL'
      ) {
        return failure('INVALID_INPUT', '当前仅支持默认全部管理权限（FULL_CONTROL）');
      }
    }

    const pageInternalId = cleanString(input?.pageInternalId);
    if (pageInternalId) {
      const identityCheck = assertFiveWayAssetIdentity({
        expected: {
          accountId: bound?.accountId || context?.accountId,
          bmId: context?.bmId || PERSONAL_SCOPE_ID,
          assetType: 'page',
          profileId,
          pageInternalId
        },
        observed: {
          accountId: bound?.accountId || context?.accountId,
          bmId: context?.bmId || PERSONAL_SCOPE_ID,
          assetType: 'page',
          profileId,
          pageInternalId
        },
        operation: 'invitePagePersonalAdmin',
        channel: 'browser-session',
        mode: 'live'
      });
      if (!identityCheck.ok) return identityCheck;
    }

    const scale = Number.isInteger(contract?.constants?.scale) && contract.constants.scale > 0
      ? contract.constants.scale
      : 2;

    const res = await callWwwGraphql({
      friendlyName: contract?.graphql?.friendlyName,
      docId: contract?.graphql?.docId,
      variables: {
        input: {
          additional_profile_id: profileId,
          admin_id: targetUserId,
          grant_full_control: true,
          actor_id: profileId,
          client_mutation_id: nextMutationId()
        },
        scale
      },
      av: profileId,
      user: profileId,
      signal,
      contract,
      onAuthFailure,
      operation: 'invitePagePersonalAdmin',
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    const dataRoot = res.data?.data;
    const isLiveInvite =
      contract?.graphql?.friendlyName === 'ProfilePlusCoreAppAdminInviteMutation' ||
      Object.hasOwn(dataRoot ?? {}, 'profile_plus_core_admin_invite');

    let inviteSent;
    let extractedInviteId = null;
    if (isLiveInvite) {
      const inviteObj = dataRoot?.profile_plus_core_admin_invite;
      inviteSent = inviteObj?.is_invite_sent;
      const outgoing = inviteObj?.profile_with_biz_tools?.outgoing_core_app_admin_invites;
      if (inviteSent === true && Array.isArray(outgoing)) {
        const matched = outgoing.find(entry => cleanString(entry?.admin_profile?.id) === targetUserId);
        extractedInviteId =
          cleanString(matched?.profile_admin_invite_id) ||
          cleanString(matched?.id) ||
          null;
      }
    } else {
      inviteSent = findPayloadField(dataRoot, 'is_invite_sent');
    }

    if (inviteSent === true) {
      return {
        ok: true,
        data: {
          profileId,
          targetUserId,
          isInviteSent: true,
          acknowledged: true,
          ...(extractedInviteId ? { inviteId: extractedInviteId } : {})
        }
      };
    }
    if (inviteSent === false) {
      return normalizeTransportFailure({
        operation: 'invitePagePersonalAdmin',
        stage: 'invite-rejected',
        method: 'POST',
        code: 'ITEM_FAILED',
        message: '平台拒绝了本次主页管理员授权邀请'
      });
    }
    return normalizeTransportFailure({
      operation: 'invitePagePersonalAdmin',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '主页授权邀请回执不明确（缺少 is_invite_sent），结果待核验'
    });
  }

  async function handleCancelPageAdminInvite({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const inviteId = cleanString(input?.inviteId) || cleanString(input?.id);
    const profileId = cleanString(input?.profileId);
    if (!inviteId || !isNumericId(profileId)) {
      return failure('INVALID_INPUT', '缺少可用的待处理邀请标识或主页 Profile ID');
    }

    const pageInternalId = cleanString(input?.pageInternalId);
    if (pageInternalId) {
      const identityCheck = assertFiveWayAssetIdentity({
        expected: {
          accountId: bound?.accountId || context?.accountId,
          bmId: context?.bmId || PERSONAL_SCOPE_ID,
          assetType: 'page',
          profileId,
          pageInternalId
        },
        observed: {
          accountId: bound?.accountId || context?.accountId,
          bmId: context?.bmId || PERSONAL_SCOPE_ID,
          assetType: 'page',
          profileId,
          pageInternalId
        },
        operation: 'cancelPageAdminInvite',
        channel: 'browser-session',
        mode: 'live'
      });
      if (!identityCheck.ok) return identityCheck;
    }

    const scale = Number.isInteger(contract?.constants?.scale) && contract.constants.scale > 0
      ? contract.constants.scale
      : 2;

    const res = await callWwwGraphql({
      friendlyName: contract?.graphql?.friendlyName,
      docId: contract?.graphql?.docId,
      variables: {
        input: {
          profile_admin_invite_id: inviteId,
          profile_with_biz_tools_id: profileId,
          actor_id: profileId,
          client_mutation_id: nextMutationId()
        },
        scale
      },
      av: profileId,
      user: profileId,
      signal,
      contract,
      onAuthFailure,
      operation: 'cancelPageAdminInvite',
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    const dataRoot = res.data?.data;
    const isLiveCancel =
      contract?.graphql?.friendlyName === 'ProfilePlusCancelAdminInviteMutation' ||
      Object.hasOwn(dataRoot ?? {}, 'cancel_profile_plus_admin_invite');

    if (isLiveCancel) {
      const cancelObj = dataRoot?.cancel_profile_plus_admin_invite;
      const hasLimited = Object.hasOwn(cancelObj ?? {}, 'outgoing_limited_access_role_admin_invites');
      const hasValidArrays =
        isPlainObject(cancelObj) &&
        cleanString(cancelObj.id) === profileId &&
        Array.isArray(cancelObj.outgoing_core_app_admin_invites) &&
        (!hasLimited || Array.isArray(cancelObj.outgoing_limited_access_role_admin_invites));
      if (!hasValidArrays) {
        return normalizeTransportFailure({
          operation: 'cancelPageAdminInvite',
          stage: 'missing-ack',
          method: 'POST',
          code: 'RESULT_UNKNOWN',
          message: '撤销待处理主页授权回执不明确，结果待核验'
        });
      }
      const remaining = [
        ...cancelObj.outgoing_core_app_admin_invites,
        ...(Array.isArray(cancelObj.outgoing_limited_access_role_admin_invites)
          ? cancelObj.outgoing_limited_access_role_admin_invites
          : [])
      ];
      const stillPresent = remaining.some(item =>
        cleanString(item?.profile_admin_invite_id) === inviteId ||
        cleanString(item?.id) === inviteId
      );
      if (!stillPresent) {
        return { ok: true, data: { inviteId, profileId, cancelled: true } };
      }
      return normalizeTransportFailure({
        operation: 'cancelPageAdminInvite',
        stage: 'invite-still-present',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '撤销待处理主页授权后目标邀请仍存在，结果待核验'
      });
    }

    const cancelled =
      findPayloadField(dataRoot, 'is_invite_cancelled') ??
      findPayloadField(dataRoot, 'is_cancelled') ??
      findPayloadField(dataRoot, 'cancelled') ??
      findPayloadField(dataRoot, 'canceled') ??
      findPayloadField(dataRoot, 'success');
    if (cancelled === true) {
      return { ok: true, data: { inviteId, cancelled: true } };
    }
    if (cancelled === false) {
      return normalizeTransportFailure({
        operation: 'cancelPageAdminInvite',
        stage: 'rejected',
        method: 'POST',
        code: 'ITEM_FAILED',
        message: '撤销待处理主页授权失败'
      });
    }
    return normalizeTransportFailure({
      operation: 'cancelPageAdminInvite',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '撤销待处理主页授权回执不明确，结果待核验'
    });
  }

  async function handleRemovePagePersonalAdmin({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const adminUserId = cleanString(input?.adminUserId) || cleanString(input?.userId) || cleanString(input?.id);
    const profileId = cleanString(input?.profileId);
    if (!adminUserId || !isNumericId(profileId)) {
      return failure('INVALID_INPUT', '管理员或主页 Profile ID 无效');
    }

    const gate = await verifyScopeAndGate({ signal, beforeSend, bound, context });
    if (!gate.ok) return gate;

    if (adminUserId === gate.accountId) {
      return normalizeTransportFailure({
        operation: 'removePagePersonalAdmin',
        stage: 'self-protected',
        method: 'POST',
        code: 'SELF_REMOVAL_BLOCKED',
        message: '禁止移除当前登录账号自身'
      });
    }

    const res = await callWwwGraphql({
      friendlyName: contract?.graphql?.friendlyName,
      docId: contract?.graphql?.docId,
      variables: {
        input: {
          profile_id: profileId,
          admin_user_id: adminUserId
        }
      },
      av: isNumericId(input?.profileId) ? input.profileId : undefined,
      signal,
      contract,
      onAuthFailure,
      operation: 'removePagePersonalAdmin',
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    const removed =
      findPayloadField(res.data?.data, 'is_admin_removed') ??
      findPayloadField(res.data?.data, 'is_removed') ??
      findPayloadField(res.data?.data, 'removed') ??
      findPayloadField(res.data?.data, 'success');
    if (removed === true) {
      return { ok: true, data: { profileId, adminUserId, removed: true } };
    }
    if (removed === false) {
      return normalizeTransportFailure({
        operation: 'removePagePersonalAdmin',
        stage: 'rejected',
        method: 'POST',
        code: 'ITEM_FAILED',
        message: '移除主页个人管理员失败'
      });
    }
    return normalizeTransportFailure({
      operation: 'removePagePersonalAdmin',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '移除主页个人管理员回执不明确，结果待核验'
    });
  }

  const pageAdminRemovalTransport = createPageAdminRemovalTransport({
    callWwwGraphql,
    verifyScopeAndGate,
    normalizeTransportFailure,
    findPayloadField,
    isNumericId,
    cleanString,
    failure
  });

  return async function pageSessionTransport({ operation, input = {}, context = {}, signal, beforeSend, onProgress, contract }) {
    const method = contract?.method ?? (['listPages', 'readPageAdsEligibility', 'readPageAdminPermissions', 'resolvePageTargetUser'].includes(operation) ? 'GET' : 'POST');
    try {
      if (!PAGE_SESSION_OPERATIONS.has(operation)) {
        return failure('CONTRACT_UNCONFIGURED', '契约未配置');
      }
      const bound = {
        accountId: context?.accountId ?? null,
        revision: revision()
      };
      const onAuthFailure = () => sessionProvider.invalidate?.(bound.accountId);
      const args = { input, context, contract, signal, beforeSend, onProgress, onAuthFailure, bound };

      let result;
      switch (operation) {
        case 'listPages':
          result = await handleListPages(args);
          break;
        case 'readPageAdsEligibility':
          result = await handleReadPageAdsEligibility(args);
          break;
        case 'readPageAdminPermissions':
          result = await handleReadPageAdminPermissions(args);
          break;
        case 'resolvePageTargetUser':
          result = await handleResolvePageTargetUser(args);
          break;
        case 'switchPageProfile':
          result = await handleSwitchPageProfile(args);
          break;
        case 'reauthPagePassword':
          result = await handleReauthPagePassword(args);
          break;
        case 'invitePagePersonalAdmin':
          result = await handleInvitePagePersonalAdmin(args);
          break;
        case 'cancelPageAdminInvite':
          result = await handleCancelPageAdminInvite(args);
          break;
        case 'removePagePersonalAdmin':
          result = await pageAdminRemovalTransport.handleRemovePagePersonalAdmin(args);
          break;
        case 'removePagePartnerBm':
          result = await pageAdminRemovalTransport.handleRemovePagePartnerBm(args);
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
