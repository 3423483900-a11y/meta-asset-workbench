import { BM_SESSION_OPERATIONS, READ_ONLY_OPERATIONS, failure } from '../contract-adapter.mjs';
import { logLiveWarning, recordDiagnostic } from '../session-diagnostics.mjs';
import { computeJazoest, extractDtsgTokens } from '../session-provider.mjs';
import { extractTwoStepChallengePayload } from './two-step-verification.mjs';
import { createBmAdAccountWriteTransport } from './bm-ad-account-write-transport.mjs';
import { createBmGraphMemberTransport } from './bm-graph-member-transport.mjs';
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

export const BIZ_ORIGIN = 'https://business.facebook.com';
export const B_GRAPH_ORIGIN = 'https://b-graph.facebook.com';
export const B_GRAPH_GRAPHQL_URL = `${B_GRAPH_ORIGIN}/graphql`;

const BIZ_PAGES_COMET_REQ = '11';
const BIZ_PAGES_CRN = 'comet.bizweb.BusinessCometBizSuiteSettingsPagesRoute';
const BIZ_PEOPLE_COMET_REQ = '11';
const BIZ_PEOPLE_CRN = 'comet.bizweb.BusinessCometBizSuiteSettingsBusinessUsersRoute';
const BIZ_PAGES_TYPEAHEAD_PATH = '/pages/typeahead/ajax/';
const BIZ_SEARCH_TYPEAHEAD_PATH = '/ajax/typeahead/search.php';

const ACCOUNT_SCOPED_BM_OPS = new Set(['listBusinesses', 'readSelfBusinessUsers', 'readBmInvitation', 'acceptBmInvitation']);
const SELF_BUSINESS_USERS_CACHE_TTL_MS = 5 * 60 * 1000;
const INVITE_PASSTHROUGH_KEYS = ['chosen_account_type', 'invite_join_id', 'biz_login_source', 'join_id'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FACEBOOK_PAGE_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'business.facebook.com'
]);

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function cleanString(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed && trimmed !== 'undefined' ? trimmed : '';
}

function resolveClientTimezoneId(input) {
  const explicit = cleanString(input?.clientTimezoneId ?? input?.client_timezone_id);
  if (explicit) return explicit;
  try {
    const resolved = cleanString(Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (resolved) return resolved;
  } catch {
    // Fallback to UTC when Intl timezone is unavailable.
  }
  return 'UTC';
}

function toNumericString(value) {
  if (isNumericId(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return null;
}

function extractProfileIdFromUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isNumericId(trimmed)) return trimmed;
  if (!trimmed.startsWith('/') && !trimmed.startsWith('https://')) return null;
  try {
    const parsed = new URL(trimmed, 'https://www.facebook.com');
    if (parsed.protocol !== 'https:' || !FACEBOOK_PAGE_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    if (parsed.pathname === '/profile.php') {
      const id = parsed.searchParams.get('id');
      return isNumericId(id) ? id : null;
    }
    const match = /^\/(\d+)\/?$/.exec(parsed.pathname);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function isWhitelistedFacebookVanityPageUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.startsWith('/') && !trimmed.startsWith('https://'))) return false;
  try {
    const parsed = new URL(trimmed, 'https://www.facebook.com');
    if (
      parsed.protocol !== 'https:' ||
      !FACEBOOK_PAGE_HOSTS.has(parsed.hostname.toLowerCase()) ||
      parsed.port !== '' ||
      parsed.username !== '' ||
      parsed.password !== ''
    ) {
      return false;
    }
    if (parsed.pathname === '/profile.php') return false;
    const match = /^\/([a-zA-Z0-9._-]{2,100})\/?$/.exec(parsed.pathname);
    return Boolean(match && !isNumericId(match[1]));
  } catch {
    return false;
  }
}

function buildQplJoinId(input) {
  const explicit = cleanString(input?.qplJoinID);
  if (explicit) return explicit;
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  const part = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${Date.now().toString(16).slice(-8)}-${part()}-4${part().slice(1)}-8${part().slice(1)}-${part()}${part()}${part()}`;
}

function resolvePermittedTaskIds({ variant, permissionKeys, constants }) {
  const catalogs = constants?.taskCatalogs;
  if (!variant || !isPlainObject(catalogs) || !Object.hasOwn(catalogs, variant) || !isPlainObject(catalogs[variant])) {
    return { ok: false, message: '不支持的主页资产类型变体，已阻断申请' };
  }
  const catalog = catalogs[variant];
  const keys = permissionKeys === undefined ? constants?.defaultTaskKeys : permissionKeys;
  if (!Array.isArray(keys) || keys.length === 0) {
    return { ok: false, message: '请提供有效的主页权限列表' };
  }

  const catalogIds = new Set(Object.values(catalog));
  const taskIds = [];
  const seen = new Set();

  for (const rawKey of keys) {
    const normKey = cleanString(rawKey).toUpperCase();
    if (!normKey) {
      return { ok: false, message: '包含无效的主页权限键，已阻断申请' };
    }
    let canonicalKey = null;
    if (Object.hasOwn(catalog, normKey)) {
      canonicalKey = normKey;
    } else if (
      variant === 'PROFILE_PLUS_DELEGATE_PAGE' &&
      !normKey.startsWith('PROFILE_PLUS_') &&
      Object.hasOwn(catalog, `PROFILE_PLUS_${normKey}`)
    ) {
      canonicalKey = `PROFILE_PLUS_${normKey}`;
    } else {
      return { ok: false, message: '包含当前主页变体不支持的权限项，已阻断跨变体混用' };
    }

    const taskId = catalog[canonicalKey];
    if (!isNumericId(taskId)) {
      return { ok: false, message: '权限目录配置无效，已阻断申请' };
    }
    if (!seen.has(taskId)) {
      seen.add(taskId);
      taskIds.push(taskId);
    }

    const implied = constants?.softImpliedTasks?.[canonicalKey];
    if (Array.isArray(implied)) {
      for (const impliedId of implied) {
        if (isNumericId(impliedId) && catalogIds.has(impliedId) && !seen.has(impliedId)) {
          seen.add(impliedId);
          taskIds.push(impliedId);
        }
      }
    }
  }

  if (taskIds.length === 0) {
    return { ok: false, message: '未能解析出有效的主页权限 task_id' };
  }
  return { ok: true, taskIds };
}

function extractAdAccountBusinessId(row) {
  const candidates = [
    toNumericString(row?.account_id),
    toNumericString(row?.legacy_account_id),
    toNumericString(row?.business_object_ui_id),
    typeof row?.id === 'string' ? (/^act_(\d+)$/.exec(row.id)?.[1] ?? null) : null
  ].filter(Boolean);
  if (!candidates.length) return null;
  const unique = [...new Set(candidates)];
  return unique.length === 1 ? unique[0] : null;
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

function findBusinessUsersContainer(root) {
  if (!root || typeof root !== 'object') return null;
  const queue = [root];
  const visited = new Set();
  while (queue.length > 0) {
    const curr = queue.shift();
    if (!curr || typeof curr !== 'object' || visited.has(curr)) continue;
    visited.add(curr);
    if (!Array.isArray(curr) && isPlainObject(curr.business_users_and_invitations)) {
      return {
        businessId: isNumericId(curr.id) ? curr.id : null,
        connection: curr.business_users_and_invitations
      };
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

function extractBalancedJsonObjects(text, anchorIndex) {
  const results = [];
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
            const found = findBusinessUsersContainer(parsed);
            if (found) return found;
          } catch {
            // Try outer enclosing brace.
          }
          break;
        }
      }
    }
    if (results.length > 0) break;
  }
  return null;
}

/**
 * Extract DSH-2 Relay SSR preload `business_users_and_invitations` payload from Business Manager HTML.
 */
export function extractBmPeoplePreload(html) {
  if (typeof html !== 'string' || !html) return null;
  const trimmed = html.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('for')) {
    try {
      const found = findBusinessUsersContainer(parseJsonBody(trimmed));
      if (found) return found;
    } catch {
      // Fall through to script scanning.
    }
  }

  const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let scriptMatch;
  while ((scriptMatch = scriptRe.exec(html)) !== null) {
    const content = scriptMatch[1];
    if (!content.includes('business_users_and_invitations')) continue;
    const directTrim = content.trim();
    if (directTrim.startsWith('{') || directTrim.startsWith('[')) {
      try {
        const found = findBusinessUsersContainer(JSON.parse(directTrim));
        if (found) return found;
      } catch {
        // Fall through to balanced object extraction.
      }
    }
    const anchor = content.indexOf('business_users_and_invitations');
    if (anchor >= 0) {
      const found = extractBalancedJsonObjects(content, anchor);
      if (found) return found;
    }
  }

  const fallbackAnchor = html.indexOf('business_users_and_invitations');
  if (fallbackAnchor >= 0) {
    return extractBalancedJsonObjects(html, fallbackAnchor);
  }
  return null;
}

function normalizeBmPersonEdge(edge) {
  const node = isPlainObject(edge?.node) ? edge.node : isPlainObject(edge) ? edge : null;
  if (!node) return null;
  const typename = cleanString(node.__typename);
  const pickCol = key => (isPlainObject(node[key]) ? node[key] : (isPlainObject(edge?.[key]) ? edge[key] : {}));
  const roleCol = pickCol('roleColumn');
  const nameCol = pickCol('nameColumn');
  const statusCol = pickCol('statusColumn');
  const actionsCol = pickCol('actionsColumn');
  const userInfo = pickCol('userInfoForSelection');
  const bulkPerms = pickCol('bulkUpdatePermissionsData');

  const roleRequestStatus = cleanString(roleCol.role_request_status) || cleanString(node.role_request_status);
  const upperRoleStatus = roleRequestStatus.toUpperCase();
  const isInvite =
    typename === 'BusinessRoleRequest' ||
    upperRoleStatus === 'PENDING' ||
    upperRoleStatus === 'PENDING_INTEGRITY_REVIEW';

  const invitedEmail = cleanString(nameCol.invited_email);
  const pendingEmail =
    cleanString(nameCol.pending_email) ||
    cleanString(nameCol.pendingEmail) ||
    cleanString(statusCol.pending_email) ||
    cleanString(statusCol.pendingEmail) ||
    cleanString(actionsCol.pendingEmail) ||
    cleanString(actionsCol.pending_email);
  const actionsEmail =
    cleanString(actionsCol.email) ||
    cleanString(statusCol.email) ||
    cleanString(nameCol.email) ||
    cleanString(userInfo.email);
  const email = invitedEmail || pendingEmail || actionsEmail || '';

  const rawTasks = [
    ...(Array.isArray(roleCol.permitted_business_account_tasks) ? roleCol.permitted_business_account_tasks : []),
    ...(Array.isArray(userInfo.permitted_business_account_tasks) ? userInfo.permitted_business_account_tasks : []),
    ...(Array.isArray(bulkPerms.permitted_business_account_tasks) ? bulkPerms.permitted_business_account_tasks : [])
  ];
  const seenTasks = new Set();
  const permittedBusinessAccountTasks = [];
  for (const task of rawTasks) {
    const taskId = typeof task === 'string'
      ? task.trim()
      : (isPlainObject(task) && typeof task.task_id === 'string' ? task.task_id.trim() : '');
    if (!taskId || /^PROFILE_PLUS_/i.test(taskId) || seenTasks.has(taskId)) continue;
    seenTasks.add(taskId);
    permittedBusinessAccountTasks.push(taskId);
  }

  const id = cleanString(node.id) || cleanString(userInfo.id) || cleanString(nameCol.id);
  const businessUserID = cleanString(node.businessUserID) || cleanString(actionsCol.businessUserID);
  const userId =
    cleanString(node.userId) ||
    cleanString(userInfo.user_id) ||
    cleanString(nameCol.user_id) ||
    cleanString(actionsCol.user_id) ||
    '';
  if (!id && !businessUserID && !email) return null;

  const fullName = [cleanString(nameCol.firstName), cleanString(nameCol.lastName)].filter(Boolean).join(' ');
  const name =
    cleanString(node.name) ||
    cleanString(node.businessUserName) ||
    cleanString(userInfo.name) ||
    cleanString(nameCol.name) ||
    fullName ||
    cleanString(nameCol.invited_name);

  const pendingBusinessSars = [
    statusCol.pending_business_sars,
    actionsCol.pending_business_sars,
    node.pending_business_sars,
    edge?.pending_business_sars
  ].find(list => Array.isArray(list) && list.length > 0) ?? [];

  const hasAdminRemovalUnderIntegrityReview = Boolean(
    statusCol.has_admin_removal_under_integrity_review ||
    actionsCol.has_admin_removal_under_integrity_review ||
    node.has_admin_removal_under_integrity_review ||
    edge?.has_admin_removal_under_integrity_review ||
    pendingBusinessSars.some(sar => cleanString(sar?.action_type) === 'BUSINESS_REMOVE_USER')
  );

  return {
    typename: typename || (isInvite ? 'BusinessRoleRequest' : 'BusinessUser'),
    kind: isInvite ? 'invite' : 'member',
    id,
    businessUserID,
    userId,
    name,
    email,
    invitedEmail,
    pendingEmail,
    actionsEmail,
    roleRequestStatus: roleRequestStatus || null,
    roleSummary: cleanString(roleCol.permitted_business_account_tasks_summary) ||
      cleanString(roleCol.primary_access_summary) ||
      cleanString(roleCol.advanced_access_summary),
    permittedBusinessAccountTasks,
    canViewerRemoveResult:
      statusCol.can_viewer_remove_result ??
      actionsCol.can_viewer_remove_result ??
      node.can_viewer_remove_result ??
      null,
    hasAdminRemovalUnderIntegrityReview,
    pendingBusinessSars,
    isLastMv4bKeyAdmin: Boolean(
      statusCol.is_last_mv4b_key_admin ??
      actionsCol.is_last_mv4b_key_admin ??
      node.is_last_mv4b_key_admin
    ),
    isInvitationCancellable: [
      actionsCol.is_invitation_cancellable,
      statusCol.is_invitation_cancellable,
      node.is_invitation_cancellable
    ].find(v => typeof v === 'boolean') ?? null,
    cursor: cleanString(node.cursor) || cleanString(edge?.cursor) || null
  };
}

const INVITATION_CONTEXT_TTL_MS = 10 * 60 * 1000;
const INVITATION_SPECIFIC_PROP_KEYS = [
  'inviteID',
  'inviteJoinID',
  'joinID',
  'inviteeEmail',
  'requestStatus',
  'shouldShowEmailVerificationModal'
];

function hashTokenFingerprint(token) {
  let h1 = 0x811c9dc5n;
  let h2 = 0xcbf29ce484222325n;
  const str = String(token ?? '');
  for (let i = 0; i < str.length; i += 1) {
    const code = BigInt(str.charCodeAt(i));
    h1 = ((h1 ^ code) * 0x01000193n) & 0xffffffffn;
    h2 = ((h2 ^ code) * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return (((h1 << 32n) ^ h2) & 0xffffffffffffn).toString(16).padStart(12, '0');
}

function readBalancedJsonObject(text, startIndex) {
  if (typeof text !== 'string' || startIndex < 0 || text[startIndex] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let j = startIndex; j < text.length; j += 1) {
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
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(startIndex, j + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function findInvitationProps(root) {
  if (!root || typeof root !== 'object') return null;
  const queue = [root];
  const visited = new Set();
  while (queue.length > 0) {
    const curr = queue.shift();
    if (!curr || typeof curr !== 'object' || visited.has(curr)) continue;
    visited.add(curr);
    if (
      !Array.isArray(curr) &&
      INVITATION_SPECIFIC_PROP_KEYS.some(key => Object.hasOwn(curr, key)) &&
      (Object.hasOwn(curr, 'businessID') || Object.hasOwn(curr, 'inviteID') || Object.hasOwn(curr, 'requestStatus'))
    ) {
      return curr;
    }
    const children = Array.isArray(curr) ? curr : Object.values(curr);
    for (const value of children) {
      if (value && typeof value === 'object') queue.push(value);
    }
  }
  return null;
}

function nodeContainsAnchorText(node, anchorText, visited = new Set()) {
  if (typeof node === 'string') return node.includes(anchorText);
  if (!node || typeof node !== 'object' || visited.has(node)) return false;
  visited.add(node);
  const children = Array.isArray(node) ? node : Object.values(node);
  return children.some(child => nodeContainsAnchorText(child, anchorText, visited));
}

function findAnchoredInvitationProps(root, anchorText = 'BusinessInvitationPageView') {
  if (!root || typeof root !== 'object') return null;
  const queue = [root];
  const visited = new Set();
  while (queue.length > 0) {
    const curr = queue.shift();
    if (!curr || typeof curr !== 'object' || visited.has(curr)) continue;
    visited.add(curr);
    if (Array.isArray(curr) && curr.some(item => typeof item === 'string' && item.includes(anchorText))) {
      const hit = findInvitationProps(curr);
      if (hit) return hit;
    }
    const children = Array.isArray(curr) ? curr : Object.values(curr);
    for (const value of children) {
      if (value && typeof value === 'object') queue.push(value);
    }
  }
  return nodeContainsAnchorText(root, anchorText) ? findInvitationProps(root) : null;
}

function extractInvitationViewerId(html) {
  if (typeof html !== 'string' || !html) return null;
  const re = /"CurrentUserInitialData"\s*,\s*\[\]\s*,\s*\{/g;
  let sawCurrentUserBlock = false;
  let match;
  while ((match = re.exec(html)) !== null) {
    sawCurrentUserBlock = true;
    const objStart = match.index + match[0].length - 1;
    const parsed = readBalancedJsonObject(html, objStart);
    if (parsed) {
      for (const key of ['USER_ID', 'ACCOUNT_ID']) {
        const val = cleanString(parsed?.[key]);
        if (isNumericId(val) && val !== '0') return val;
      }
    }
  }
  if (sawCurrentUserBlock) return null;
  for (const key of ['USER_ID', 'ACCOUNT_ID']) {
    const fieldRe = new RegExp(`"${key}"\\s*:\\s*"(\\d+)"`, 'g');
    let m;
    while ((m = fieldRe.exec(html)) !== null) {
      if (m[1] !== '0') return m[1];
    }
  }
  return null;
}

/**
 * Extract BusinessInvitationPageView SSR props, viewerId, and DTSG/LSD tokens from GET /invitation/ HTML.
 */
export function extractInvitationSsrContext(html) {
  if (typeof html !== 'string' || !html || !html.includes('BusinessInvitationPageView')) {
    return null;
  }

  let props = null;
  const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let scriptMatch;
  while ((scriptMatch = scriptRe.exec(html)) !== null) {
    const content = scriptMatch[1];
    if (!content.includes('BusinessInvitationPageView')) continue;
    const trimmed = content.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const found = findAnchoredInvitationProps(JSON.parse(trimmed));
        if (found) {
          props = found;
          break;
        }
      } catch {
        // Fallback to scanning balanced objects around anchor.
      }
    }
    const anchor = content.indexOf('BusinessInvitationPageView');
    if (anchor >= 0) {
      for (let idx = content.indexOf('{', anchor); idx !== -1; idx = content.indexOf('{', idx + 1)) {
        const candidate = readBalancedJsonObject(content, idx);
        const found = candidate ? findInvitationProps(candidate) : null;
        if (found) {
          props = found;
          break;
        }
      }
      if (props) break;
    }
  }

  if (!props) {
    const anchor = html.indexOf('BusinessInvitationPageView');
    if (anchor >= 0) {
      for (let idx = html.indexOf('{', anchor); idx !== -1; idx = html.indexOf('{', idx + 1)) {
        const candidate = readBalancedJsonObject(html, idx);
        const found = candidate ? findInvitationProps(candidate) : null;
        if (found) {
          props = found;
          break;
        }
      }
    }
  }

  if (!props) return null;
  return {
    props,
    viewerId: extractInvitationViewerId(html),
    dtsg: extractDtsgTokens(html)
  };
}

/**
 * Split full name into { firstName, lastName } for BM invitation acceptance form.
 * Explicit non-empty overrides win; single-character or empty names fail-closed (null).
 */
export function splitInvitationFullName(userName, { firstName, lastName } = {}) {
  const explicitFirst = cleanString(firstName);
  const explicitLast = cleanString(lastName);
  if (explicitFirst && explicitLast) {
    return { firstName: explicitFirst, lastName: explicitLast };
  }
  const cleaned = cleanString(userName);
  if (!cleaned) return null;
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
  }
  if (cleaned.length >= 2) {
    return { lastName: cleaned.slice(0, 1), firstName: cleaned.slice(1) };
  }
  return null;
}

function buildPassthroughParams(input = {}) {
  const params = {};
  for (const key of INVITE_PASSTHROUGH_KEYS) {
    const value = input?.[key];
    if (typeof value === 'string' && value.trim()) {
      params[key] = value.trim();
    }
  }
  return params;
}

function extractInvitationEvidence(text) {
  const parseCandidate = data => {
    if (!isPlainObject(data)) return null;
    const queue = [data];
    const visited = new Set();
    let invitedUserId = null;
    let viewerId = null;
    let businessId = null;
    let businessName = '';
    let status = '';
    while (queue.length > 0) {
      const curr = queue.shift();
      if (!curr || typeof curr !== 'object' || visited.has(curr)) continue;
      visited.add(curr);
      if (!Array.isArray(curr)) {
        for (const key of ['invited_user_id', 'invitee_id', 'invitedUserId', 'recipient_id', 'user_id']) {
          if (!invitedUserId && isNumericId(curr[key])) invitedUserId = curr[key];
        }
        for (const key of ['viewer_id', 'viewerId', 'actor_id', 'current_user_id']) {
          if (!viewerId && isNumericId(curr[key])) viewerId = curr[key];
        }
        if (!viewerId && isPlainObject(curr.viewer) && isNumericId(curr.viewer.id)) {
          viewerId = curr.viewer.id;
        }
        if (!businessId && isPlainObject(curr.business) && isNumericId(curr.business.id)) {
          businessId = curr.business.id;
          if (!businessName && typeof curr.business.name === 'string') businessName = curr.business.name;
        }
        if (!businessId && isNumericId(curr.business_id)) businessId = curr.business_id;
        if (!businessName && typeof curr.business_name === 'string') businessName = curr.business_name;
        if (!status && typeof curr.invitation_status === 'string') status = curr.invitation_status;
        if (!status && typeof curr.status === 'string') status = curr.status;
      }
      for (const value of Array.isArray(curr) ? curr : Object.values(curr)) {
        if (value && typeof value === 'object') queue.push(value);
      }
    }
    if (invitedUserId || viewerId || businessId) {
      return { invitedUserId, viewerId, businessId, businessName, status };
    }
    return null;
  };

  try {
    const parsed = parseJsonBody(text);
    const hit = parseCandidate(parsed);
    if (hit) return hit;
  } catch {
    // HTML document fallback below.
  }

  const invitedUserId =
    /"(?:invited_user_id|invitee_id|invitedUserId|recipient_id)"\s*:\s*"(\d+)"/.exec(text)?.[1] ?? null;
  const viewerId =
    /"(?:viewer_id|viewerId|actor_id|USER_ID|ACCOUNT_ID)"\s*:\s*"(\d+)"/.exec(text)?.[1] ?? null;
  const businessId =
    /"business_id"\s*:\s*"(\d+)"/.exec(text)?.[1] ??
    /"business"\s*:\s*\{[^}]*"id"\s*:\s*"(\d+)"/.exec(text)?.[1] ??
    null;
  const businessName =
    /"business_name"\s*:\s*"([^"]+)"/.exec(text)?.[1] ??
    /"business"\s*:\s*\{[^}]*"name"\s*:\s*"([^"]+)"/.exec(text)?.[1] ??
    '';
  const status = /"(?:invitation_status|status)"\s*:\s*"([A-Z_]+)"/i.exec(text)?.[1] ?? '';

  if (!invitedUserId && !viewerId && !businessId) return null;
  return { invitedUserId, viewerId, businessId, businessName, status };
}

/**
 * Create the BM domain browser-session transport.
 * All handlers catch internal errors and normalize failures via normalizeTransportFailure.
 */
export function createBmSessionTransport({ sessionProvider, fetchImpl = globalThis.fetch, now = Date.now, challengeVault = null } = {}) {
  if (!sessionProvider) throw new Error('sessionProvider is required');

  let bizReqSeq = 0;
  const invitationContextCache = new Map();
  const selfBusinessUsersCache = new Map();
  const selfBusinessUsersInflight = new Map();
  const revision = () => sessionProvider.getSessionRevision?.() ?? 0;

  function clearSelfBusinessUsersCache() {
    selfBusinessUsersCache.clear();
    selfBusinessUsersInflight.clear();
  }

  function cloneSelfBusinessUsersData(data) {
    const byBmId = {};
    for (const [bmId, entry] of Object.entries(data?.byBmId ?? {})) {
      byBmId[bmId] = { ...entry };
    }
    return {
      byBmId,
      count: Object.keys(byBmId).length,
      complete: true
    };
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
      .filter(err => err !== undefined && err !== null && err !== false && err !== 0 && err !== '')
      .map(err => {
        if (typeof err === 'number' && Number.isSafeInteger(err)) return { code: err };
        if (err && typeof err === 'object' && err.code === undefined && err.error_code !== undefined) {
          return { ...err, code: err.error_code };
        }
        return err;
      });

    if (rawErrors.length === 0 && (body?.error_code === SECURITY_REAUTH_CODE || hasReauthChallenge(body))) {
      rawErrors.push({
        code: body?.error_code ?? SECURITY_REAUTH_CODE,
        challenge_type:
          body?.challenge_type ?? body?.description?.challenge_type ?? body?.error_data?.challenge_type,
        ...(body?.description !== undefined ? { description: body.description } : {}),
        ...(body?.description_raw !== undefined ? { description_raw: body.description_raw } : {}),
        ...(body?.error_data !== undefined ? { error_data: body.error_data } : {}),
        ...(body?.extensions !== undefined ? { extensions: body.extensions } : {})
      });
    }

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
            scopeId: challengeMeta.bmId ?? challengeMeta.context?.bmId ?? 'ACCOUNT',
            origin: 'biz',
            actorId: challengeMeta.actorId ?? challengeMeta.bound.accountId,
            bmId: isNumericId(challengeMeta.bmId) ? challengeMeta.bmId : null,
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

  async function resolveToken(contract, bmId, signal) {
    const getByKind = kind => {
      if (kind === 'EAAI') {
        return sessionProvider.getWebSession({ signal }).then(r => (r.ok ? { ok: true, data: r.data.eaai } : r));
      }
      if (kind === 'EAAB') return sessionProvider.getEaabToken({ signal });
      if (kind === 'EAAG') return sessionProvider.getEaagToken(isNumericId(bmId) ? bmId : undefined, { signal });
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

  async function verifyScopeAndGate({ operation, input, context, signal, beforeSend, bound }) {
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
    if (ACCOUNT_SCOPED_BM_OPS.has(operation)) {
      if (context.bmId !== 'ACCOUNT' && !isNumericId(context.bmId)) {
        return failure('SCOPE_DENIED', '当前操作作用域无效，请先核实账号级会话');
      }
    } else {
      if (!isNumericId(context.bmId)) {
        return failure('SCOPE_DENIED', '当前操作需要有效的 BM 作用域');
      }
      if (input?.bmId !== undefined && input.bmId !== context.bmId) {
        return failure('SCOPE_DENIED', '请求的目标 BM 与当前会话作用域不一致');
      }
    }
    const stop = beforeSend?.({ accountId: currentUserId, bmId: context.bmId });
    if (stop) return stop;
    return { ok: true, accountId: currentUserId };
  }

  async function callAdsGraph({
    apiVersion = 'v16.0',
    path,
    method = 'GET',
    params = {},
    token,
    signal,
    contract,
    onAuthFailure,
    operation,
    input,
    context,
    beforeSend,
    bound
  }) {
    const gate = await verifyScopeAndGate({ operation, input, context, signal, beforeSend, bound });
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
      actorId: gate.accountId,
      bmId: context?.bmId ?? null
    });
  }

  async function getDtsgParams(bmId, signal) {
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
    return {
      ok: true,
      data: {
        fbDtsg: validDtsg,
        lsd: validLsd,
        hs: cleanString(dtsgRes.data?.hs),
        rev: cleanString(dtsgRes.data?.rev),
        spinR: cleanString(dtsgRes.data?.spinR),
        spinB: cleanString(dtsgRes.data?.spinB),
        spinT: cleanString(dtsgRes.data?.spinT)
      }
    };
  }

  function appendBizBaseForm(body, { accountId, bmId, dtsg, cometReq = '1', crn }) {
    body.set('av', accountId);
    body.set('__user', accountId);
    body.set('__a', '1');
    body.set('__req', (++bizReqSeq).toString(36));
    body.set('__comet_req', cleanString(cometReq) || '1');
    body.set('server_timestamps', 'true');
    if (isNumericId(bmId)) body.set('__bid', bmId);
    const cleanCrn = cleanString(crn);
    if (cleanCrn) body.set('__crn', cleanCrn);
    if (dtsg.hs) body.set('__hs', dtsg.hs);
    if (dtsg.rev) body.set('__rev', dtsg.rev);
    if (dtsg.spinR) body.set('__spin_r', dtsg.spinR);
    if (dtsg.spinB) body.set('__spin_b', dtsg.spinB);
    if (dtsg.spinT) body.set('__spin_t', dtsg.spinT);
    body.set('fb_dtsg', dtsg.fbDtsg);
    body.set('lsd', dtsg.lsd);
    body.set('jazoest', computeJazoest(dtsg.fbDtsg));
  }

  async function callBizGraphql({
    friendlyName,
    docId,
    variables,
    bmId,
    cometReq = '1',
    crn,
    signal,
    contract,
    onAuthFailure,
    operation,
    input,
    context,
    beforeSend,
    bound
  }) {
    const cleanName = cleanString(friendlyName);
    const cleanDoc = cleanString(docId);
    if (!cleanName || !isNumericId(cleanDoc)) {
      return failure('CONTRACT_UNCONFIGURED', '缺少有效的 GraphQL 契约配置');
    }
    const preGate = await verifyScopeAndGate({ operation, input, context, signal, beforeSend, bound });
    if (!preGate.ok) return preGate;
    const dtsgRes = await getDtsgParams(bmId, signal);
    if (!dtsgRes.ok) return dtsgRes;
    const gate = await verifyScopeAndGate({ operation, input, context, signal, beforeSend, bound });
    if (!gate.ok) return gate;

    const body = new URLSearchParams();
    appendBizBaseForm(body, { accountId: gate.accountId, bmId, dtsg: dtsgRes.data, cometReq, crn });
    body.set('fb_api_caller_class', 'RelayModern');
    body.set('fb_api_req_friendly_name', cleanName);
    body.set('doc_id', cleanDoc);
    if (variables !== undefined) body.set('variables', JSON.stringify(variables));

    const response = await fetchImpl(BIZ_GRAPHQL_URL, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-FB-LSD': dtsgRes.data.lsd,
        'X-FB-Friendly-Name': cleanName
      },
      body
    });
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    return readMetaJsonResponse(response, contract, operation, onAuthFailure, {
      bound,
      context,
      actorId: gate.accountId,
      bmId
    });
  }

  async function callBizTypeahead({
    path,
    bmId,
    params,
    dtsg,
    signal,
    contract,
    onAuthFailure,
    operation,
    input,
    context,
    beforeSend,
    bound
  }) {
    const gate = await verifyScopeAndGate({ operation, input, context, signal, beforeSend, bound });
    if (!gate.ok) return gate;

    const targetUrl = new URL(path, BIZ_ORIGIN);
    targetUrl.searchParams.set('business_id', bmId);

    const body = new URLSearchParams();
    appendBizBaseForm(body, {
      accountId: gate.accountId,
      bmId,
      dtsg,
      cometReq: BIZ_PAGES_COMET_REQ,
      crn: BIZ_PAGES_CRN
    });
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value !== undefined && value !== null) {
        body.set(key, String(value));
      }
    }

    const response = await fetchImpl(targetUrl, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-FB-LSD': dtsg.lsd
      },
      body
    });
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    return readMetaJsonResponse(response, contract, operation, onAuthFailure, {
      bound,
      context,
      actorId: gate.accountId,
      bmId
    });
  }

  async function handleListBusinesses({ input, context, contract, signal, beforeSend, onProgress, onAuthFailure, bound }) {
    let filterSet = null;
    if (input?.bmIds !== undefined) {
      if (!Array.isArray(input.bmIds) || !input.bmIds.every(isNumericId)) {
        return failure('INVALID_INPUT', 'BM ID 过滤列表无效');
      }
      filterSet = new Set(input.bmIds);
    }

    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;

    const businesses = [];
    const seenIds = new Set();
    const seenCursors = new Set();
    let after;
    let lastEndCursor = null;
    let pageCount = 0;

    for (;;) {
      const res = await callAdsGraph({
        apiVersion: contract.apiVersion,
        path: contract.path?.length ? contract.path : ['me', 'businesses'],
        method: 'GET',
        params: {
          fields: 'name,id,verification_status,sharing_eligibility_status,permitted_roles',
          limit: '700',
          ...(after ? { after } : {})
        },
        token: tokenRes.data,
        signal,
        contract,
        onAuthFailure,
        operation: 'listBusinesses',
        input,
        context,
        beforeSend,
        bound
      });
      if (!res.ok) return res;
      if (!Array.isArray(res.data?.data)) {
        return normalizeTransportFailure({
          operation: 'listBusinesses',
          stage: 'invalid-response',
          code: 'READ_FAILED',
          message: '读取 BM 列表失败 · 响应缺少数据清单'
        });
      }
      pageCount += 1;
      for (const entry of res.data.data) {
        if (!isNumericId(entry?.id) || seenIds.has(entry.id)) continue;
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
          operation: 'listBusinesses',
          stage: 'invalid-paging',
          code: 'READ_FAILED',
          message: '读取 BM 列表失败 · 分页信息不完整或游标重复'
        });
      }
      try {
        onProgress?.({
          completed: pageCount,
          total: null,
          itemCount: businesses.length,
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

    const filtered = filterSet ? businesses.filter(bm => filterSet.has(bm.id)) : businesses;
    return {
      ok: true,
      data: {
        items: filtered,
        totalBeforeFilter: businesses.length,
        page_info: { has_next_page: false, end_cursor: lastEndCursor },
        complete: true
      }
    };
  }

  async function handleReadSelfBusinessUsers({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const preGate = await verifyScopeAndGate({ operation: 'readSelfBusinessUsers', input, context, signal, beforeSend, bound });
    if (!preGate.ok) return preGate;

    const cacheKey = `${bound.accountId}:${bound.revision}`;
    if (input?.forceRefresh !== true) {
      const cached = selfBusinessUsersCache.get(cacheKey);
      if (cached && cached.expiresAt > now()) {
        return { ok: true, data: cloneSelfBusinessUsersData(cached.data) };
      }
      if (cached) selfBusinessUsersCache.delete(cacheKey);

      const inflight = selfBusinessUsersInflight.get(cacheKey);
      if (inflight) {
        const shared = await inflight;
        if (signal?.aborted || revision() !== bound.revision) {
          return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
        }
        const postStop = beforeSend?.({ accountId: bound.accountId, bmId: context.bmId });
        if (postStop) return postStop;
        if (shared?.ok) {
          return { ok: true, data: cloneSelfBusinessUsersData(shared.data) };
        }
        if (shared?.code !== 'IDENTITY_UNVERIFIED') {
          return shared;
        }
      }
    }

    const task = (async () => {
      const tokenRes = await resolveToken(contract, context.bmId, signal);
      if (!tokenRes.ok) {
        if (GLOBAL_STOP_CODES.has(tokenRes.code)) clearSelfBusinessUsersCache();
        return tokenRes;
      }

      const byBmId = {};
      const seenCursors = new Set();
      let after;

      for (;;) {
        const res = await callAdsGraph({
          apiVersion: contract?.apiVersion || 'v18.0',
          path: contract?.path?.length ? contract.path : ['me', 'business_users'],
          method: 'GET',
          params: {
            fields: 'id,business{id},email,name',
            limit: '100',
            ...(after ? { after } : {})
          },
          token: tokenRes.data,
          signal,
          contract,
          onAuthFailure,
          operation: 'readSelfBusinessUsers',
          input,
          context,
          beforeSend,
          bound
        });
        if (!res.ok) {
          if (GLOBAL_STOP_CODES.has(res.code)) clearSelfBusinessUsersCache();
          return res;
        }
        if (!Array.isArray(res.data?.data)) {
          return normalizeTransportFailure({
            operation: 'readSelfBusinessUsers',
            stage: 'invalid-response',
            code: 'READ_FAILED',
            message: '读取当前账号 BM 成员身份失败 · 响应缺少数据清单'
          });
        }
        for (const entry of res.data.data) {
          const businessUserId = toNumericString(entry?.id);
          const bmId = toNumericString(entry?.business?.id);
          if (!businessUserId || !bmId) continue;
          byBmId[bmId] = {
            businessUserId,
            bmId,
            email: cleanString(entry?.email),
            name: cleanString(entry?.name)
          };
        }
        const pageInfo = normalizePageInfo(res.data, { seenCursors });
        if (pageInfo.has_next_page === undefined) {
          return normalizeTransportFailure({
            operation: 'readSelfBusinessUsers',
            stage: 'invalid-paging',
            code: 'READ_FAILED',
            message: '读取当前账号 BM 成员身份失败 · 分页信息不完整或游标重复'
          });
        }
        if (pageInfo.has_next_page !== true) break;
        seenCursors.add(pageInfo.end_cursor);
        after = pageInfo.end_cursor;
      }

      const data = {
        byBmId,
        count: Object.keys(byBmId).length,
        complete: true
      };
      if (signal?.aborted || revision() !== bound.revision) {
        return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
      }
      if (selfBusinessUsersInflight.get(cacheKey) === task) {
        selfBusinessUsersCache.set(cacheKey, {
          data,
          expiresAt: now() + SELF_BUSINESS_USERS_CACHE_TTL_MS
        });
      }
      return { ok: true, data: cloneSelfBusinessUsersData(data) };
    })();

    selfBusinessUsersInflight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      if (selfBusinessUsersInflight.get(cacheKey) === task) {
        selfBusinessUsersInflight.delete(cacheKey);
      }
    }
  }

  function buildPeoplePaginationVars(bmId, first, cursor) {
    return {
      id: bmId,
      first,
      cursor,
      searchTerm: '',
      orderBy: 'MOST_RECENTLY_CREATED',
      asset_types: null,
      businessAccessType: null,
      businessAccountTypes: null,
      businessUserStatusType: null,
      permissions: null,
      isUnifiedSettings: true,
      shouldUseNewEmptyState: false,
      __relay_internal__pv__BizKitSettingsPeopleEmptyStaterelayprovider: false
    };
  }

  async function handleListBmPeopleAndInvites({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const bmId = input?.bmId ?? context.bmId;
    if (!isNumericId(bmId)) return failure('INVALID_INPUT', '业务编号无效');

    const gate = await verifyScopeAndGate({ operation: 'listBmPeopleAndInvites', input, context, signal, beforeSend, bound });
    if (!gate.ok) return gate;

    const items = [];
    const seenRowKeys = new Set();
    const pushEdges = edges => {
      for (const edge of edges) {
        const normalized = normalizeBmPersonEdge(edge);
        if (!normalized) continue;
        if (normalized.id) {
          const rowKey = `${normalized.kind}:${normalized.id}`;
          if (seenRowKeys.has(rowKey)) continue;
          seenRowKeys.add(rowKey);
        }
        items.push(normalized);
      }
    };

    const seenCursors = new Set();
    let rawHasNext;
    let pageInfo;
    let complete;
    let pageCount = 1;
    let diagnosticStage = 'incomplete-paging';
    const isGraphqlFirst = contract?.strategy === 'graphql';

    if (isGraphqlFirst) {
      const initialQuery = contract?.graphql ?? contract?.graphqlQueries?.pagination;
      let firstRes;
      try {
        firstRes = await callBizGraphql({
          friendlyName: initialQuery?.friendlyName,
          docId: initialQuery?.docId,
          variables: buildPeoplePaginationVars(bmId, 10, null),
          bmId,
          cometReq: BIZ_PEOPLE_COMET_REQ,
          crn: BIZ_PEOPLE_CRN,
          signal,
          contract,
          onAuthFailure,
          operation: 'listBmPeopleAndInvites',
          input,
          context,
          beforeSend,
          bound
        });
      } catch (error) {
        if (signal?.aborted || revision() !== bound.revision) {
          return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
        }
        return normalizeTransportFailure({
          operation: 'listBmPeopleAndInvites',
          stage: 'graphql-exception',
          error
        });
      }
      if (!firstRes.ok) return firstRes;

      const firstNode = firstRes.data?.data?.node;
      const firstConn = firstNode?.business_users_and_invitations;
      if (!isNumericId(firstNode?.id) || firstNode.id !== bmId) {
        return normalizeTransportFailure({
          operation: 'listBmPeopleAndInvites',
          stage: 'scope-mismatch',
          code: 'READ_FAILED',
          message: '读取 BM 人员与邀请列表失败 · 响应 BM 与目标作用域不符'
        });
      }
      if (!isPlainObject(firstConn) || !Array.isArray(firstConn.edges)) {
        return normalizeTransportFailure({
          operation: 'listBmPeopleAndInvites',
          stage: 'invalid-response',
          code: 'READ_FAILED',
          message: '读取 BM 人员与邀请列表失败 · 响应缺少人员与邀请清单'
        });
      }
      pushEdges(firstConn.edges);
      rawHasNext = firstConn.page_info?.has_next_page;
      pageInfo = normalizePageInfo(firstConn, { seenCursors, requirePageInfo: true });
      complete = pageInfo.has_next_page === false;
    } else {
      const pathSegments = contract?.path?.length ? contract.path : ['latest', 'settings', 'business_users'];
      const targetUrl = new URL(`/${pathSegments.join('/')}`, BIZ_ORIGIN);
      targetUrl.searchParams.set('business_id', bmId);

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

      if (response?.url && !sameOriginUrl(response.url, BIZ_ORIGIN)) {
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
          operation: 'listBmPeopleAndInvites',
          stage: 'http',
          status: response.status,
          code: 'READ_FAILED',
          message: '读取 BM 人员与邀请列表失败'
        });
      }

      const extracted = extractBmPeoplePreload(text);
      if (!extracted || !Array.isArray(extracted.connection?.edges)) {
        return normalizeTransportFailure({
          operation: 'listBmPeopleAndInvites',
          stage: 'invalid-response',
          code: 'READ_FAILED',
          message: '读取 BM 人员与邀请列表失败 · 未能解析服务端预载数据'
        });
      }
      if (!isNumericId(extracted.businessId) || extracted.businessId !== bmId) {
        return normalizeTransportFailure({
          operation: 'listBmPeopleAndInvites',
          stage: 'scope-mismatch',
          code: 'READ_FAILED',
          message: '读取 BM 人员与邀请列表失败 · 响应 BM 与目标作用域不符'
        });
      }

      pushEdges(extracted.connection.edges);
      rawHasNext = extracted.connection?.page_info?.has_next_page;
      pageInfo = normalizePageInfo(extracted.connection, { seenCursors, requirePageInfo: true });
      complete = pageInfo.has_next_page === false;
    }

    const paginationQuery = contract?.graphqlQueries?.pagination ?? (isGraphqlFirst ? contract?.graphql : null);
    const hasPaginationQuery = Boolean(
      cleanString(paginationQuery?.friendlyName) && isNumericId(cleanString(paginationQuery?.docId))
    );

    if (pageInfo.has_next_page === true && hasPaginationQuery) {
      while (pageInfo.has_next_page === true) {
        const cursor = pageInfo.end_cursor;
        seenCursors.add(cursor);

        let pageRes;
        try {
          pageRes = await callBizGraphql({
            friendlyName: paginationQuery.friendlyName,
            docId: paginationQuery.docId,
            variables: buildPeoplePaginationVars(bmId, 10, cursor),
            bmId,
            cometReq: BIZ_PEOPLE_COMET_REQ,
            crn: BIZ_PEOPLE_CRN,
            signal,
            contract,
            onAuthFailure,
            operation: 'listBmPeopleAndInvites',
            input,
            context,
            beforeSend,
            bound
          });
        } catch {
          if (signal?.aborted || revision() !== bound.revision) {
            return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
          }
          complete = false;
          pageInfo = { has_next_page: undefined, end_cursor: cursor };
          diagnosticStage = 'paging-exception';
          break;
        }

        if (!pageRes.ok) {
          if (GLOBAL_STOP_CODES.has(pageRes.code)) {
            return pageRes;
          }
          complete = false;
          pageInfo = { has_next_page: undefined, end_cursor: cursor };
          diagnosticStage = 'paging-read-failed';
          break;
        }

        const node = pageRes.data?.data?.node;
        const conn = node?.business_users_and_invitations;
        if (!isNumericId(node?.id) || node.id !== bmId || !isPlainObject(conn) || !Array.isArray(conn.edges)) {
          complete = false;
          pageInfo = { has_next_page: undefined, end_cursor: cursor };
          diagnosticStage = 'invalid-paging-response';
          break;
        }

        pushEdges(conn.edges);
        pageCount += 1;
        rawHasNext = conn.page_info?.has_next_page;
        pageInfo = normalizePageInfo(conn, { seenCursors, requirePageInfo: true });
        if (pageInfo.has_next_page === false) {
          complete = true;
          break;
        }
        if (pageInfo.has_next_page === undefined) {
          complete = false;
          diagnosticStage = 'invalid-paging';
          break;
        }
      }
    }

    if (!complete) {
      recordDiagnostic({
        operation: 'listBmPeopleAndInvites',
        stage: diagnosticStage,
        channel: 'browser-session',
        mode: 'live',
        errorCode: 'READ_FAILED',
        hasNextPage: typeof rawHasNext === 'boolean' ? rawHasNext : undefined,
        pageCount,
        itemCount: items.length,
        ok: false
      });
    }

    return {
      ok: true,
      data: {
        bmId,
        items,
        page_info: {
          has_next_page: pageInfo.has_next_page,
          end_cursor: pageInfo.end_cursor
        },
        complete
      }
    };
  }

  async function handleListBmAdAccounts({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const bmId = input?.bmId ?? context.bmId;
    if (!isNumericId(bmId)) return failure('INVALID_INPUT', '业务编号无效');

    const tokenRes = await resolveToken(contract, bmId, signal);
    if (!tokenRes.ok) return tokenRes;

    const mapAccounts = (rows, ownership) => {
      const out = [];
      for (const row of rows) {
        const accountId = extractAdAccountBusinessId(row);
        if (!accountId) continue;
        out.push({
          businessId: accountId,
          adAccountId: accountId,
          name: typeof row?.name === 'string' ? row.name : '',
          accountStatus: Number.isSafeInteger(row?.account_status) ? row.account_status : null,
          disableReason: Number.isSafeInteger(row?.disable_reason) ? row.disable_reason : null,
          ownership,
          assetType: 'adAccount'
        });
      }
      return out;
    };

    const firstRes = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path: [bmId],
      method: 'GET',
      params: {
        fields: 'owned_ad_accounts.limit(5000){account_id,name,account_status,disable_reason},client_ad_accounts.limit(5000){account_id,name,account_status,disable_reason}'
      },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'listBmAdAccounts',
      input,
      context,
      beforeSend,
      bound
    });
    if (!firstRes.ok) return firstRes;

    const ownedConn = firstRes.data?.owned_ad_accounts;
    const clientConn = firstRes.data?.client_ad_accounts;
    if (ownedConn !== undefined && !Array.isArray(ownedConn?.data)) {
      return normalizeTransportFailure({
        operation: 'listBmAdAccounts',
        stage: 'invalid-response',
        code: 'READ_FAILED',
        message: '读取 BM 广告账户失败 · owned_ad_accounts 格式无效'
      });
    }
    if (clientConn !== undefined && !Array.isArray(clientConn?.data)) {
      return normalizeTransportFailure({
        operation: 'listBmAdAccounts',
        stage: 'invalid-response',
        code: 'READ_FAILED',
        message: '读取 BM 广告账户失败 · client_ad_accounts 格式无效'
      });
    }

    const ownedItems = ownedConn ? mapAccounts(ownedConn.data, 'owned') : [];
    const clientItems = clientConn ? mapAccounts(clientConn.data, 'client') : [];

    const readEdgeRest = async (edge, firstPage, targetList) => {
      if (!firstPage) return { ok: true, endCursor: null };
      const seenCursors = new Set();
      let pageInfo = normalizePageInfo(firstPage, { seenCursors });
      if (pageInfo.has_next_page === undefined) {
        return normalizeTransportFailure({
          operation: 'listBmAdAccounts',
          stage: 'invalid-paging',
          code: 'READ_FAILED',
          message: '读取 BM 广告账户失败 · 分页信息不完整或游标重复'
        });
      }
      while (pageInfo.has_next_page === true) {
        seenCursors.add(pageInfo.end_cursor);
        const pageRes = await callAdsGraph({
          apiVersion: contract.apiVersion,
          path: [bmId, edge],
          method: 'GET',
          params: {
            fields: 'account_id,name,account_status,disable_reason',
            limit: '5000',
            after: pageInfo.end_cursor
          },
          token: tokenRes.data,
          signal,
          contract,
          onAuthFailure,
          operation: 'listBmAdAccounts',
          input,
          context,
          beforeSend,
          bound
        });
        if (!pageRes.ok) return pageRes;
        if (!Array.isArray(pageRes.data?.data)) {
          return normalizeTransportFailure({
            operation: 'listBmAdAccounts',
            stage: 'invalid-response',
            code: 'READ_FAILED',
            message: '读取 BM 广告账户失败 · 分页数据无效'
          });
        }
        targetList.push(...mapAccounts(pageRes.data.data, edge === 'owned_ad_accounts' ? 'owned' : 'client'));
        pageInfo = normalizePageInfo(pageRes.data, { seenCursors });
        if (pageInfo.has_next_page === undefined) {
          return normalizeTransportFailure({
            operation: 'listBmAdAccounts',
            stage: 'invalid-paging',
            code: 'READ_FAILED',
            message: '读取 BM 广告账户失败 · 分页信息不完整或游标重复'
          });
        }
      }
      return { ok: true, endCursor: pageInfo.end_cursor };
    };

    const ownedRest = await readEdgeRest('owned_ad_accounts', ownedConn, ownedItems);
    if (!ownedRest.ok) return ownedRest;
    const clientRest = await readEdgeRest('client_ad_accounts', clientConn, clientItems);
    if (!clientRest.ok) return clientRest;

    const mergedById = new Map();
    for (const row of ownedItems) {
      mergedById.set(row.adAccountId, row);
    }
    for (const row of clientItems) {
      if (!mergedById.has(row.adAccountId)) {
        mergedById.set(row.adAccountId, row);
      }
    }

    return {
      ok: true,
      data: {
        bmId,
        items: [...mergedById.values()],
        owned: ownedItems,
        client: clientItems,
        page_info: {
          has_next_page: false,
          end_cursor: clientRest.endCursor ?? ownedRest.endCursor ?? null
        },
        complete: true
      }
    };
  }

  async function handleReadBmInvitation({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const token = cleanString(input?.token);
    if (!token) return failure('INVALID_INPUT', '缺少有效的 BM 邀请 token');

    const gate = await verifyScopeAndGate({ operation: 'readBmInvitation', input, context, signal, beforeSend, bound });
    if (!gate.ok) return gate;

    const passthrough = buildPassthroughParams(input);
    const pathSegments = contract.path?.length ? contract.path : ['invitation'];
    const targetUrl = new URL(`/${pathSegments.join('/')}/`, BIZ_ORIGIN);
    targetUrl.searchParams.set('token', token);
    for (const [k, v] of Object.entries(passthrough)) {
      targetUrl.searchParams.set(k, v);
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

    if (response?.url) {
      const parsedResUrl = sameOriginUrl(response.url, BIZ_ORIGIN);
      if (!parsedResUrl) {
        const redirectedIssue = detectAuthPageIssue(response, '');
        if (redirectedIssue) {
          if (redirectedIssue.code !== 'RATE_LIMITED') onAuthFailure?.();
          return redirectedIssue;
        }
        return failure('IDENTITY_UNVERIFIED', '会话页面来源不匹配，请重新核验');
      }
      if (/^\/business\/loginpage(?:\/|$)/i.test(parsedResUrl.pathname)) {
        onAuthFailure?.();
        return failure('LOGIN_REQUIRED', '请先在 Meta 商务管理平台点击「用 Facebook 继续」建立会话');
      }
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
        operation: 'readBmInvitation',
        stage: 'http',
        status: response.status,
        code: 'READ_FAILED',
        message: '读取 BM 邀请详情失败'
      });
    }

    const ssr = extractInvitationSsrContext(text);
    if (ssr) {
      if (!isNumericId(ssr.viewerId)) {
        return normalizeTransportFailure({
          operation: 'readBmInvitation',
          stage: 'viewer-unverified',
          code: 'IDENTITY_UNVERIFIED',
          message: '无法核验邀请页面当前登录账号，请重新核验'
        });
      }
      if (ssr.viewerId !== gate.accountId) {
        return normalizeTransportFailure({
          operation: 'readBmInvitation',
          stage: 'identity-mismatch',
          code: 'IDENTITY_MISMATCH',
          message: '当前登录账号与邀请页面会话账号不一致，已阻断接受'
        });
      }

      const props = ssr.props;
      const businessId = cleanString(props.businessID);
      const inviteId = cleanString(props.inviteID);
      const inviteJoinId = cleanString(props.inviteJoinID) || cleanString(props.joinID);
      if (!isNumericId(businessId) || !inviteId || !inviteJoinId) {
        return normalizeTransportFailure({
          operation: 'readBmInvitation',
          stage: 'ssr-props-missing',
          code: 'READ_FAILED',
          message: '邀请页 SSR 载荷缺少必要字段，已阻断接受'
        });
      }
      const propsToken = cleanString(props.token);
      if (propsToken && propsToken !== token) {
        return normalizeTransportFailure({
          operation: 'readBmInvitation',
          stage: 'token-mismatch',
          code: 'READ_FAILED',
          message: '邀请页载荷令牌与请求链接不一致，已阻断接受'
        });
      }
      if (props.shouldShowEmailVerificationModal === true) {
        return normalizeTransportFailure({
          operation: 'readBmInvitation',
          stage: 'email-verification-required',
          code: 'ITEM_FAILED',
          message: '该邀请要求先在原生页验证公司邮箱'
        });
      }

      const businessName = cleanString(props.businessName);
      const inviteeEmail = cleanString(props.inviteeEmail);
      const userName = cleanString(props.userName);
      const requestStatus = props.requestStatus;
      if (requestStatus !== 1) {
        return {
          ok: true,
          data: {
            identityMatched: true,
            identityVerificationMode: 'ssr-viewer-session',
            accountId: gate.accountId,
            viewerId: ssr.viewerId,
            invitedUserId: null,
            businessId,
            businessName,
            inviteId,
            inviteeEmail,
            inviteJoinId,
            userName,
            requestStatus: Number.isSafeInteger(requestStatus) ? requestStatus : null,
            status: 'INVALID',
            passthrough
          }
        };
      }

      invitationContextCache.set(`${gate.accountId}:${hashTokenFingerprint(token)}`, {
        dtsg: ssr.dtsg,
        businessId,
        inviteJoinId,
        inviteeEmail,
        userName,
        revision: bound.revision,
        expiresAt: Date.now() + INVITATION_CONTEXT_TTL_MS
      });

      return {
        ok: true,
        data: {
          identityMatched: true,
          identityVerificationMode: 'ssr-viewer-session',
          accountId: gate.accountId,
          viewerId: ssr.viewerId,
          invitedUserId: null,
          businessId,
          businessName,
          inviteId,
          inviteeEmail,
          inviteJoinId,
          userName,
          requestStatus: 1,
          status: 'PENDING',
          passthrough
        }
      };
    }

    const evidence = extractInvitationEvidence(text);
    if (!evidence || !evidence.invitedUserId) {
      return normalizeTransportFailure({
        operation: 'readBmInvitation',
        stage: 'identity-missing',
        code: 'READ_FAILED',
        message: '无法核验邀请详情中的受邀账号身份（缺少 invitedUserId），已阻断接受操作'
      });
    }
    if (evidence.invitedUserId !== gate.accountId) {
      return normalizeTransportFailure({
        operation: 'readBmInvitation',
        stage: 'identity-mismatch',
        code: 'IDENTITY_MISMATCH',
        message: '当前登录账号与邀请链接的受邀身份不一致，已阻断接受'
      });
    }
    if (evidence.viewerId && evidence.viewerId !== gate.accountId) {
      return normalizeTransportFailure({
        operation: 'readBmInvitation',
        stage: 'viewer-mismatch',
        code: 'IDENTITY_UNVERIFIED',
        message: '邀请页面会话身份与当前账号不符，请重新核验'
      });
    }

    return {
      ok: true,
      data: {
        identityMatched: true,
        accountId: gate.accountId,
        invitedUserId: evidence.invitedUserId,
        businessId: evidence.businessId,
        businessName: evidence.businessName,
        status: evidence.status || 'PENDING',
        passthrough
      }
    };
  }

  async function handleAcceptBmInvitation({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const inviteToken = cleanString(input?.token);
    if (!inviteToken) return failure('INVALID_INPUT', '缺少有效的 BM 邀请 token');

    if (contract.strategy === 'form') {
      const receiveMarketing = contract?.constants?.receiveMarketingMessages;
      if (receiveMarketing !== 'false' && receiveMarketing !== 'true') {
        return failure('CONTRACT_UNCONFIGURED', '契约缺少有效的 receiveMarketingMessages 常量配置');
      }

      const gate = await verifyScopeAndGate({ operation: 'acceptBmInvitation', input, context, signal, beforeSend, bound });
      if (!gate.ok) return gate;

      const cacheKey = `${gate.accountId}:${hashTokenFingerprint(inviteToken)}`;
      try {
        const rawCached = invitationContextCache.get(cacheKey);
        const cached =
          rawCached && rawCached.revision === bound.revision && rawCached.expiresAt > Date.now()
            ? rawCached
            : null;

        const targetBusinessId = isNumericId(cleanString(input?.businessId))
          ? cleanString(input.businessId)
          : (isNumericId(cached?.businessId) ? cached.businessId : null);
        const inviteJoinId =
          cleanString(cached?.inviteJoinId) ||
          cleanString(input?.inviteJoinId) ||
          cleanString(input?.invite_join_id);
        if (!inviteJoinId) {
          return failure('INVALID_INPUT', '缺少有效的 inviteJoinId，已阻断接受邀请');
        }

        const userEmail =
          cleanString(input?.inviteeEmail) ||
          cleanString(input?.email) ||
          cleanString(cached?.inviteeEmail);
        if (!EMAIL_RE.test(userEmail)) {
          return failure('INVALID_INPUT', '缺少有效的受邀人业务邮箱');
        }

        const nameParts = splitInvitationFullName(input?.userName ?? cached?.userName, {
          firstName: input?.firstName,
          lastName: input?.lastName
        });
        if (!nameParts) {
          return failure('INVALID_INPUT', '缺少有效的受邀人姓名（至少需包含姓和名）');
        }

        let postGate = gate;
        let dtsg = cached?.dtsg;
        if (!cleanString(dtsg?.fbDtsg) || !cleanString(dtsg?.lsd)) {
          const dtsgRes = await getDtsgParams(null, signal);
          if (!dtsgRes.ok) return dtsgRes;
          dtsg = dtsgRes.data;
          postGate = await verifyScopeAndGate({ operation: 'acceptBmInvitation', input, context, signal, beforeSend, bound });
          if (!postGate.ok) return postGate;
        }
        const fbDtsg = cleanString(dtsg?.fbDtsg);
        const lsd = cleanString(dtsg?.lsd);
        if (!fbDtsg || !lsd) {
          return failure('AUTH_EXPIRED', '缺少 fb_dtsg 或 lsd 会话校验参数，请刷新 Facebook 登录态');
        }

        let mmaQplJoinId = buildQplJoinId(input);
        if (mmaQplJoinId === inviteJoinId) {
          mmaQplJoinId = buildQplJoinId({});
          if (mmaQplJoinId === inviteJoinId) {
            mmaQplJoinId = `${mmaQplJoinId}-qpl`;
          }
        }

        const pathSegments = contract.path?.length ? contract.path : ['business', 'invitation', 'login'];
        const targetUrl = new URL(`/${pathSegments.join('/')}/`, BIZ_ORIGIN);
        const body = new URLSearchParams();
        body.set('first_name', nameParts.firstName);
        body.set('last_name', nameParts.lastName);
        body.set('invitation_token', inviteToken);
        body.set('receive_marketing_messages', receiveMarketing);
        body.set('user_preferred_business_email', userEmail);
        body.set('join_id', inviteJoinId);
        body.set('mma_qpl_join_id', mmaQplJoinId);
        body.set('__user', postGate.accountId);
        body.set('__a', '1');
        body.set('__req', (++bizReqSeq).toString(36));
        if (cleanString(dtsg?.hs)) body.set('__hs', cleanString(dtsg.hs));
        body.set('dpr', '2');
        if (cleanString(dtsg?.rev)) body.set('__rev', cleanString(dtsg.rev));
        if (cleanString(dtsg?.spinR)) body.set('__spin_r', cleanString(dtsg.spinR));
        if (cleanString(dtsg?.spinB)) body.set('__spin_b', cleanString(dtsg.spinB));
        if (cleanString(dtsg?.spinT)) body.set('__spin_t', cleanString(dtsg.spinT));
        body.set('fb_dtsg', fbDtsg);
        body.set('jazoest', cleanString(dtsg?.jazoest) || computeJazoest(fbDtsg));
        body.set('lsd', lsd);

        const response = await fetchImpl(targetUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'X-FB-LSD': lsd
          },
          body,
          credentials: 'include',
          cache: 'no-store',
          redirect: 'error',
          signal
        });
        if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');

        const res = await readMetaJsonResponse(response, contract, 'acceptBmInvitation', onAuthFailure, {
          bound,
          context,
          actorId: bound.accountId,
          bmId: targetBusinessId || context?.bmId || null
        });
        if (!res.ok) return res;

        if (
          res.data?.__ar === 1 &&
          isPlainObject(res.data?.payload) &&
          !res.data.error &&
          !res.data.errorSummary &&
          !res.data.errorDescription &&
          !res.data.payload.error
        ) {
          return {
            ok: true,
            data: {
              outcome: 'accepted',
              acknowledged: true,
              businessId: targetBusinessId
            }
          };
        }

        return normalizeTransportFailure({
          operation: 'acceptBmInvitation',
          stage: 'missing-ack',
          method: 'POST',
          code: 'RESULT_UNKNOWN',
          message: '接受 BM 邀请回执不明确，结果待核验'
        });
      } finally {
        invitationContextCache.delete(cacheKey);
      }
    }

    const friendlyName = cleanString(contract?.graphql?.friendlyName);
    const docId = cleanString(contract?.graphql?.docId);
    if (!friendlyName || !isNumericId(docId)) {
      return failure('CONTRACT_UNCONFIGURED', '契约未配置');
    }

    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;

    const gate = await verifyScopeAndGate({ operation: 'acceptBmInvitation', input, context, signal, beforeSend, bound });
    if (!gate.ok) return gate;

    const passthrough = buildPassthroughParams(input);
    const variables = {
      input: {
        token: inviteToken,
        ...passthrough
      }
    };

    const targetUrl = new URL(`/${(contract.path?.length ? contract.path : ['graphql']).join('/')}`, B_GRAPH_ORIGIN);
    const body = new URLSearchParams();
    body.set('access_token', tokenRes.data);
    body.set('doc_id', docId);
    body.set('fb_api_req_friendly_name', friendlyName);
    body.set('variables', JSON.stringify(variables));

    const response = await fetchImpl(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body,
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      signal
    });
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');

    const res = await readMetaJsonResponse(response, contract, 'acceptBmInvitation', onAuthFailure, {
      bound,
      context,
      actorId: bound.accountId,
      bmId: context?.bmId ?? null
    });
    if (!res.ok) return res;

    const payload = res.data?.data?.bizapp_accept_invitation;
    if (!isPlainObject(payload)) {
      return normalizeTransportFailure({
        operation: 'acceptBmInvitation',
        stage: 'missing-ack',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '接受 BM 邀请回执不明确，结果待核验'
      });
    }

    const status = cleanString(payload.status || payload.result || '').toUpperCase();
    if (payload.already_member === true || status === 'ALREADY_MEMBER') {
      return {
        ok: true,
        data: {
          outcome: 'already_member',
          acknowledged: true,
          businessId: isNumericId(payload.business?.id) ? payload.business.id : (isNumericId(payload.business_id) ? payload.business_id : null)
        }
      };
    }
    if (['EXPIRED', 'INVALID', 'REVOKED', 'ALREADY_ACCEPTED'].includes(status) || payload.expired === true || payload.invalid === true) {
      return normalizeTransportFailure({
        operation: 'acceptBmInvitation',
        stage: 'invite-invalid',
        method: 'POST',
        code: 'INVITE_INVALID',
        message: '邀请链接已过期、失效或已被接受'
      });
    }
    if (
      payload.success === true ||
      payload.accepted === true ||
      status === 'ACCEPTED' ||
      isNumericId(payload.business?.id)
    ) {
      return {
        ok: true,
        data: {
          outcome: 'accepted',
          acknowledged: true,
          businessId: isNumericId(payload.business?.id) ? payload.business.id : (isNumericId(payload.business_id) ? payload.business_id : null)
        }
      };
    }

    return normalizeTransportFailure({
      operation: 'acceptBmInvitation',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '接受 BM 邀请回执不明确，结果待核验'
    });
  }

  const bmGraphMemberTransport = createBmGraphMemberTransport({
    fetchImpl,
    sessionProvider,
    resolveToken,
    verifyScopeAndGate,
    readMetaJsonResponse,
    normalizeTransportFailure,
    callBizGraphql,
    resolveClientTimezoneId,
    nextReqSeq: () => ++bizReqSeq,
    isNumericId,
    cleanString,
    failure
  });

  async function handleInviteBmMember(args) {
    return bmGraphMemberTransport.handleInviteBmMember(args);
  }

  async function handleRemoveBmMember({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const bmId = input?.bmId ?? context.bmId;
    const memberId = cleanString(input?.businessUserId) || cleanString(input?.memberId) || cleanString(input?.id);
    if (!isNumericId(bmId) || !memberId) return failure('INVALID_INPUT', '成员或 BM 编号无效');

    const gate = await verifyScopeAndGate({ operation: 'removeBmMember', input, context, signal, beforeSend, bound });
    if (!gate.ok) return gate;

    if (memberId === gate.accountId || input?.userId === gate.accountId) {
      return normalizeTransportFailure({
        operation: 'removeBmMember',
        stage: 'self-protected',
        method: 'POST',
        code: 'SELF_REMOVAL_BLOCKED',
        message: '禁止移除当前登录账号自身'
      });
    }

    if (contract.strategy === 'graphql') {
      if (!isNumericId(memberId)) {
        return failure('INVALID_INPUT', '成员编号须为纯数字');
      }
      const surfaceParams = contract?.constants?.surfaceParams;
      if (
        !isPlainObject(surfaceParams) ||
        Object.keys(surfaceParams).length === 0 ||
        !Object.entries(surfaceParams).every(([k, v]) => cleanString(k) && cleanString(v))
      ) {
        return failure('CONTRACT_UNCONFIGURED', '契约缺少有效的 surfaceParams 常量配置');
      }

      const reviewQuery = contract?.graphqlQueries?.sensitiveActionReview;
      if (reviewQuery) {
        const reviewRes = await callBizGraphql({
          friendlyName: reviewQuery.friendlyName,
          docId: reviewQuery.docId,
          variables: {
            reviewParams: {
              action_type: 'BUSINESS_REMOVE_USER',
              business_id: bmId,
              remove_user_params: { target_user_id: memberId }
            },
            roleRequestId: '',
            isNotAddAdmin: true
          },
          bmId,
          signal,
          contract: { ...contract, method: 'GET' },
          onAuthFailure,
          operation: 'removeBmMember',
          input,
          context,
          beforeSend,
          bound
        });
        if (!reviewRes.ok) return reviewRes;

        const reviewProcess = cleanString(
          reviewRes.data?.data?.xfb_business_sensitive_action_review?.review_process
        );
        if (reviewProcess === 'ADDITIONAL_ADMIN_APPROVAL') {
          const approvalQuery = contract?.graphqlQueries?.approvalReview;
          if (!cleanString(approvalQuery?.friendlyName) || !isNumericId(cleanString(approvalQuery?.docId))) {
            return failure('CONTRACT_UNCONFIGURED', '契约缺少有效的审批移除 GraphQL 配置');
          }
          const approvalRes = await callBizGraphql({
            friendlyName: approvalQuery.friendlyName,
            docId: approvalQuery.docId,
            variables: {
              business_user_id: memberId,
              verification: 'ADDITIONAL_ADMIN_APPROVAL'
            },
            bmId,
            cometReq: BIZ_PEOPLE_COMET_REQ,
            crn: BIZ_PEOPLE_CRN,
            signal,
            contract,
            onAuthFailure,
            operation: 'removeBmMember',
            input,
            context,
            beforeSend,
            bound
          });
          if (!approvalRes.ok) return approvalRes;

          const reviewNode = approvalRes.data?.data?.xfb_business_settings_request_business_remove_user_review;
          const reviewId = cleanString(reviewNode?.id);
          const targetUser = reviewNode?.target_business_user;
          const targetUserId = cleanString(targetUser?.id);
          const targetBmId = cleanString(targetUser?.business?.id);
          const underIntegrityReview = targetUser?.has_admin_removal_under_integrity_review === true;
          if (
            reviewId &&
            targetUserId === memberId &&
            underIntegrityReview &&
            (!targetBmId || targetBmId === bmId)
          ) {
            return {
              ok: true,
              data: {
                bmId,
                memberId,
                removed: false,
                pendingApproval: true,
                outcome: 'pending_approval',
                reviewId,
                acknowledged: true
              }
            };
          }
          return normalizeTransportFailure({
            operation: 'removeBmMember',
            stage: 'missing-approval-ack',
            method: 'POST',
            code: 'RESULT_UNKNOWN',
            message: '提交移除审批回执不明确，结果待核验'
          });
        }
        if (reviewProcess !== 'NONE') {
          return normalizeTransportFailure({
            operation: 'removeBmMember',
            stage: 'sensitive-action-review-blocked',
            method: 'POST',
            code: 'ITEM_FAILED',
            message: '敏感操作预审未放行，已阻断移除管理员'
          });
        }
      }

      const res = await callBizGraphql({
        friendlyName: contract.graphql?.friendlyName,
        docId: contract.graphql?.docId,
        variables: {
          businessID: bmId,
          businessUserID: memberId,
          surfaceParams: { ...surfaceParams }
        },
        bmId,
        signal,
        contract,
        onAuthFailure,
        operation: 'removeBmMember',
        input,
        context,
        beforeSend,
        bound
      });
      if (!res.ok) return res;

      const removedId = cleanString(
        res.data?.data?.business_settings_remove_business_user?.removed_business_user_id
      );
      if (removedId && removedId === memberId) {
        return { ok: true, data: { bmId, memberId, removed: true } };
      }
      return normalizeTransportFailure({
        operation: 'removeBmMember',
        stage: 'missing-ack',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '移除管理员回执不明确，结果待核验'
      });
    }

    const tokenRes = await resolveToken(contract, bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path: [memberId],
      method: 'DELETE',
      params: { business: bmId },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'removeBmMember',
      input,
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    if (res.data?.success === true || res.data?.data?.success === true || res.data?.data?.removed === true) {
      return { ok: true, data: { bmId, memberId, removed: true } };
    }
    return normalizeTransportFailure({
      operation: 'removeBmMember',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '移除管理员回执不明确，结果待核验'
    });
  }

  async function handleCancelBmInvite(args) {
    return bmGraphMemberTransport.handleCancelBmInvite(args);
  }

  async function handleRemoveBmAdAccount({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const bmId = input?.bmId ?? context.bmId;
    const adAccountId = cleanString(input?.adAccountId);
    if (!isNumericId(bmId) || !isNumericId(adAccountId)) return failure('INVALID_INPUT', '广告账户或 BM 编号无效');
    if (input?.ownership === 'owned') {
      return normalizeTransportFailure({
        operation: 'removeBmAdAccount',
        stage: 'owned-protected',
        method: 'POST',
        code: 'OWNED_ASSET_PROTECTED',
        message: '本 BM 自有广告账户不可移出'
      });
    }

    if (contract.strategy === 'graphql') {
      const res = await callBizGraphql({
        friendlyName: contract.graphql?.friendlyName,
        docId: contract.graphql?.docId,
        variables: { adAccountID: adAccountId, businessID: bmId },
        bmId,
        signal,
        contract,
        onAuthFailure,
        operation: 'removeBmAdAccount',
        input,
        context,
        beforeSend,
        bound
      });
      if (!res.ok) return res;

      const removedAdmarketId = cleanString(
        res.data?.data?.business_settings_remove_ad_account?.removed_admarket_id
      );
      if (isNumericId(removedAdmarketId)) {
        return { ok: true, data: { bmId, adAccountId, removedAdmarketId, removed: true } };
      }
      return normalizeTransportFailure({
        operation: 'removeBmAdAccount',
        stage: 'missing-ack',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '移除共享广告账户回执缺少有效的 removed_admarket_id，结果待核验'
      });
    }

    const tokenRes = await resolveToken(contract, bmId, signal);
    if (!tokenRes.ok) return tokenRes;
    const res = await callAdsGraph({
      apiVersion: contract.apiVersion,
      path: [bmId, 'ad_accounts'],
      method: 'DELETE',
      params: { adaccount_id: `act_${adAccountId}` },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'removeBmAdAccount',
      input,
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    if (res.data?.success === true || res.data?.data?.success === true || res.data?.data?.removed === true) {
      return { ok: true, data: { bmId, adAccountId, removed: true } };
    }
    return normalizeTransportFailure({
      operation: 'removeBmAdAccount',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '移除共享广告账户回执不明确，结果待核验'
    });
  }

  function formatOwnerBusiness(ownerBusiness) {
    if (ownerBusiness === null) return null;
    if (isPlainObject(ownerBusiness)) {
      return {
        id: toNumericString(ownerBusiness.id),
        name: cleanString(ownerBusiness.name)
      };
    }
    return undefined;
  }

  function verifyEchoedPageAndBm(payload, { pageInternalId, bmId, bmKeys = [] }) {
    const echoedPageId = toNumericString(payload?.page?.id ?? payload?.page_id);
    if (echoedPageId && echoedPageId !== pageInternalId) return false;
    for (const key of bmKeys) {
      const val = payload?.[key];
      const echoedBmId = isPlainObject(val) ? toNumericString(val.id) : toNumericString(val);
      if (echoedBmId && echoedBmId !== bmId) return false;
    }
    const nestedOwnerId = toNumericString(
      payload?.page?.ownerBusiness?.id ?? payload?.page?.owner_business?.id
    );
    if (nestedOwnerId && nestedOwnerId !== bmId) return false;
    return true;
  }

  async function handleResolveBmPage({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const bmId = input?.bmId ?? context.bmId;
    if (!isNumericId(bmId)) return failure('INVALID_INPUT', '业务编号无效');

    const isReadback = input?.readback === true;
    if (isReadback) {
      const profileId = cleanString(input?.profileId);
      const pageInternalId = cleanString(input?.pageInternalId);
      if (!isNumericId(profileId) || !isNumericId(pageInternalId)) {
        return failure('INVALID_INPUT', '写后回查缺少有效的 profileId 或 pageInternalId');
      }

      const gate = await verifyScopeAndGate({
        operation: 'resolveBmPage',
        input,
        context,
        signal,
        beforeSend,
        bound
      });
      if (!gate.ok) return gate;

      const hop3Res = await callBizGraphql({
        friendlyName: contract.graphql?.friendlyName,
        docId: contract.graphql?.docId,
        variables: {
          pageID: pageInternalId,
          businessID: bmId,
          isMMAPageClaim: false,
          isMMAPageTransfer: false
        },
        bmId,
        cometReq: BIZ_PAGES_COMET_REQ,
        crn: BIZ_PAGES_CRN,
        signal,
        contract,
        onAuthFailure,
        operation: 'resolveBmPage',
        input,
        context,
        beforeSend,
        bound
      });
      if (!hop3Res.ok) return hop3Res;

      const page = hop3Res.data?.data?.page;
      if (!isPlainObject(page)) {
        return normalizeTransportFailure({
          operation: 'resolveBmPage',
          stage: 'hop3-missing',
          code: 'READ_FAILED',
          message: '写后回查失败 · 未返回主页详情'
        });
      }

      const hop3PageId = toNumericString(page.id);
      const hop3ProfileIdRaw = extractProfileIdFromUrl(page.url) ?? toNumericString(page.profile_id ?? page.additional_profile_id);
      const vanityFallback = !hop3ProfileIdRaw && hop3PageId === pageInternalId && isWhitelistedFacebookVanityPageUrl(page.url);
      const hop3ProfileId = hop3ProfileIdRaw ?? (vanityFallback ? profileId : null);
      const identityCheck = assertFiveWayAssetIdentity({
        expected: {
          accountId: gate.accountId,
          bmId,
          assetType: 'page',
          profileId,
          pageInternalId
        },
        observed: {
          accountId: gate.accountId,
          bmId,
          assetType: 'page',
          profileId: hop3ProfileId,
          pageInternalId: hop3PageId
        },
        operation: 'resolveBmPage',
        channel: 'browser-session',
        mode: 'live'
      });
      if (!identityCheck.ok) return identityCheck;

      const variant = cleanString(page.business_object_asset_type_variant) || null;
      return {
        ok: true,
        data: {
          accountId: identityCheck.data.accountId,
          bmId: identityCheck.data.bmId,
          assetType: 'page',
          profileId: identityCheck.data.businessId,
          pageInternalId: identityCheck.data.objectId,
          dualIdVerified: true,
          readback: true,
          ...(vanityFallback ? { vanityUrlFallback: true } : {}),
          name: cleanString(page.name),
          url: cleanString(page.url),
          ownerBusiness: formatOwnerBusiness(page.ownerBusiness),
          permissionToClaim: cleanString(page.permission_to_claim_to_business) || null,
          businessObjectAssetTypeVariant: variant,
          variant,
          isMixedPermission: typeof page.page_asset_claiming_is_mixed_permission_in_target_business === 'boolean'
            ? page.page_asset_claiming_is_mixed_permission_in_target_business
            : null,
          profilePictureUri: cleanString(page.profilePirctureURI) || cleanString(page.profilePictureURI) || ''
        }
      };
    }

    if (input?.profileId !== undefined && !isNumericId(cleanString(input.profileId))) {
      return failure('INVALID_INPUT', '无效的主页 profileId');
    }
    if (input?.pageInternalId !== undefined && !isNumericId(cleanString(input.pageInternalId))) {
      return failure('INVALID_INPUT', '无效的主页 pageInternalId');
    }
    if (input?.rawId !== undefined && !isNumericId(cleanString(input.rawId))) {
      return failure('INVALID_INPUT', '无效的主页数字编号 rawId');
    }
    const inputProfileId = isNumericId(cleanString(input?.profileId)) ? cleanString(input.profileId) : null;
    const inputInternalId = isNumericId(cleanString(input?.pageInternalId)) ? cleanString(input.pageInternalId) : null;
    const inputRawId = isNumericId(cleanString(input?.rawId)) ? cleanString(input.rawId) : null;
    const rawQuery = cleanString(input?.query) || cleanString(input?.url) || '';
    const queryIsBareNumeric = isNumericId(rawQuery);
    const urlProfileId = rawQuery && !queryIsBareNumeric ? extractProfileIdFromUrl(rawQuery) : null;
    if (inputProfileId && urlProfileId && inputProfileId !== urlProfileId) {
      return failure('INVALID_INPUT', '传入的 profileId 与链接中的主页编号不一致');
    }
    if (inputProfileId && queryIsBareNumeric && inputProfileId !== rawQuery) {
      return failure('INVALID_INPUT', '传入的 profileId 与主页编号不一致');
    }
    const bareNumericRaw = inputRawId || (!inputProfileId && !inputInternalId && queryIsBareNumeric ? rawQuery : null);
    let expectedProfileId = inputProfileId ?? urlProfileId;
    let expectedInternalId = inputInternalId;
    const numericSearchTarget = queryIsBareNumeric
      ? (expectedProfileId || bareNumericRaw || rawQuery)
      : (!rawQuery ? (expectedProfileId || bareNumericRaw) : null);
    const searchValue = numericSearchTarget
      ? `https://www.facebook.com/profile.php?id=${numericSearchTarget}`
      : rawQuery;
    if (!searchValue) {
      return failure('INVALID_INPUT', '请输入主页编号或主页链接');
    }

    const dtsgRes = await getDtsgParams(bmId, signal);
    if (!dtsgRes.ok) return dtsgRes;
    const gate = await verifyScopeAndGate({
      operation: 'resolveBmPage',
      input,
      context,
      signal,
      beforeSend,
      bound
    });
    if (!gate.ok) return gate;

    // Hop 1: legacy pages typeahead ajax
    const hop1Res = await callBizTypeahead({
      path: BIZ_PAGES_TYPEAHEAD_PATH,
      bmId,
      params: {
        value: searchValue,
        existing_ids: '',
        max_results: '15',
        business_id: bmId,
        exclude_owned_pages: 'true',
        include_delegate_pages: 'true'
      },
      dtsg: dtsgRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'resolveBmPage',
      input,
      context,
      beforeSend,
      bound
    });
    if (!hop1Res.ok) return hop1Res;

    const hop1Entries = hop1Res.data?.payload?.entries;
    if (!Array.isArray(hop1Entries) || hop1Entries.length === 0) {
      return normalizeTransportFailure({
        operation: 'resolveBmPage',
        stage: 'hop1-missing',
        code: 'READ_FAILED',
        message: '主页解析失败 · Hop 1 未返回匹配的主页候选'
      });
    }
    const hop1InternalIds = new Set(
      hop1Entries
        .map(entry => toNumericString(entry?.uid) ?? toNumericString(entry?.id))
        .filter(Boolean)
    );
    if (hop1InternalIds.size === 0) {
      return normalizeTransportFailure({
        operation: 'resolveBmPage',
        stage: 'hop1-missing',
        code: 'READ_FAILED',
        message: '主页解析失败 · Hop 1 未返回有效的内部 Page ID'
      });
    }

    // Hop 2: search typeahead ajax (maps profile_id <-> page_internal_id)
    const hop2Res = await callBizTypeahead({
      path: BIZ_SEARCH_TYPEAHEAD_PATH,
      bmId,
      params: {
        value: searchValue,
        'filter[0]': 'page',
        viewer: gate.accountId,
        enable_profile_plus: 'true',
        get_delegate_page_id: 'true',
        exclude_owned_pages: 'true',
        max_results: '15',
        include_delegate_pages: 'true'
      },
      dtsg: dtsgRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'resolveBmPage',
      input,
      context,
      beforeSend,
      bound
    });
    if (!hop2Res.ok) return hop2Res;

    const hop2Entries = hop2Res.data?.payload?.entries;
    if (!Array.isArray(hop2Entries) || hop2Entries.length === 0) {
      return normalizeTransportFailure({
        operation: 'resolveBmPage',
        stage: 'hop2-missing',
        code: 'READ_FAILED',
        message: '主页解析失败 · Hop 2 未返回双 ID 映射候选'
      });
    }

    const candidates = hop2Entries.map(entry => {
      const uid = toNumericString(entry?.uid);
      const id = toNumericString(entry?.id);
      const profileId = extractProfileIdFromUrl(entry?.path) ?? toNumericString(entry?.profile_id);
      return {
        accountId: gate.accountId,
        bmId,
        assetType: 'page',
        ...(profileId ? { profileId } : {}),
        ...(uid ? { objectId: uid } : {}),
        ...(id ? { internalObjectId: id } : {}),
        isUnowned: typeof entry?.is_unowned === 'boolean' ? entry.is_unowned : null
      };
    });

    if (!expectedProfileId && (bareNumericRaw || expectedInternalId)) {
      const targetNum = expectedInternalId || bareNumericRaw;
      const matched = candidates.filter(
        c => (!expectedInternalId && c.profileId === targetNum) || c.objectId === targetNum || c.internalObjectId === targetNum
      );
      const distinctProfiles = [...new Set(matched.map(c => c.profileId).filter(Boolean))];
      const distinctObjects = [...new Set(matched.map(c => c.objectId || c.internalObjectId).filter(Boolean))];
      if (matched.length === 0 || distinctProfiles.length === 0) {
        return normalizeTransportFailure({
          operation: 'resolveBmPage',
          stage: 'identity-missing',
          code: 'READ_FAILED',
          message: '资产五项互证 · 未核实到与输入编号匹配的主页 Profile ID'
        });
      }
      if (distinctProfiles.length > 1 || distinctObjects.length > 1) {
        return normalizeTransportFailure({
          operation: 'resolveBmPage',
          stage: 'identity-ambiguous',
          code: 'READ_FAILED',
          message: '资产五项互证 · 检索结果命中多个主页编号，请改用精确主页链接'
        });
      }
      expectedProfileId = distinctProfiles[0];
      expectedInternalId = expectedInternalId || distinctObjects[0];
    }

    if (!expectedProfileId) {
      const distinctProfiles = [...new Set(candidates.map(c => c.profileId).filter(Boolean))];
      if (distinctProfiles.length === 0) {
        return normalizeTransportFailure({
          operation: 'resolveBmPage',
          stage: 'identity-missing',
          code: 'READ_FAILED',
          message: '资产五项互证 · 未核实到有效的主页 Profile ID'
        });
      }
      if (distinctProfiles.length > 1) {
        return normalizeTransportFailure({
          operation: 'resolveBmPage',
          stage: 'identity-ambiguous',
          code: 'READ_FAILED',
          message: '资产五项互证 · 检索结果命中多个主页 Profile ID，请改用精确链接或编号'
        });
      }
      expectedProfileId = distinctProfiles[0];
    }

    const preCheck = assertFiveWayAssetIdentity({
      expected: {
        accountId: gate.accountId,
        bmId,
        assetType: 'page',
        profileId: expectedProfileId,
        ...(expectedInternalId ? { pageInternalId: expectedInternalId } : {})
      },
      candidates,
      operation: 'resolveBmPage',
      channel: 'browser-session',
      mode: 'live'
    });
    if (!preCheck.ok) return preCheck;

    const candidatePageInternalId = preCheck.data.objectId;
    if (!hop1InternalIds.has(candidatePageInternalId)) {
      return normalizeTransportFailure({
        operation: 'resolveBmPage',
        stage: 'hop1-mismatch',
        code: 'READ_FAILED',
        message: '主页双 ID 解析失败 · Hop 1 与 Hop 2 返回的内部 Page ID 不一致'
      });
    }

    // Hop 3: GraphQL page claim/selection details
    const hop3Res = await callBizGraphql({
      friendlyName: contract.graphql?.friendlyName,
      docId: contract.graphql?.docId,
      variables: {
        pageID: candidatePageInternalId,
        businessID: bmId,
        isMMAPageClaim: false,
        isMMAPageTransfer: false
      },
      bmId,
      cometReq: BIZ_PAGES_COMET_REQ,
      crn: BIZ_PAGES_CRN,
      signal,
      contract,
      onAuthFailure,
      operation: 'resolveBmPage',
      input,
      context,
      beforeSend,
      bound
    });
    if (!hop3Res.ok) return hop3Res;

    const page = hop3Res.data?.data?.page;
    if (!isPlainObject(page)) {
      return normalizeTransportFailure({
        operation: 'resolveBmPage',
        stage: 'hop3-missing',
        code: 'READ_FAILED',
        message: '主页双 ID 解析失败 · Hop 3 未返回主页详情'
      });
    }

    const hop3PageId = toNumericString(page.id);
    const hop3ProfileIdRaw = extractProfileIdFromUrl(page.url) ?? toNumericString(page.profile_id ?? page.additional_profile_id);
    const vanityFallback = !hop3ProfileIdRaw && hop3PageId === candidatePageInternalId && isWhitelistedFacebookVanityPageUrl(page.url);
    const hop3ProfileId = hop3ProfileIdRaw ?? (vanityFallback ? expectedProfileId : null);
    const finalCheck = assertFiveWayAssetIdentity({
      expected: {
        accountId: gate.accountId,
        bmId,
        assetType: 'page',
        profileId: expectedProfileId,
        pageInternalId: candidatePageInternalId
      },
      candidates,
      observed: {
        accountId: gate.accountId,
        bmId,
        assetType: 'page',
        profileId: hop3ProfileId,
        pageInternalId: hop3PageId
      },
      operation: 'resolveBmPage',
      channel: 'browser-session',
      mode: 'live'
    });
    if (!finalCheck.ok) return finalCheck;

    const matchedHop2 = candidates.find(
      c => c.profileId === finalCheck.data.businessId &&
        (c.objectId === finalCheck.data.objectId || c.internalObjectId === finalCheck.data.objectId)
    );
    const variant = cleanString(page.business_object_asset_type_variant) || null;
    return {
      ok: true,
      data: {
        accountId: finalCheck.data.accountId,
        bmId: finalCheck.data.bmId,
        assetType: 'page',
        profileId: finalCheck.data.businessId,
        pageInternalId: finalCheck.data.objectId,
        dualIdVerified: true,
        readback: false,
        ...(vanityFallback ? { vanityUrlFallback: true } : {}),
        name: cleanString(page.name),
        url: cleanString(page.url),
        ownerBusiness: formatOwnerBusiness(page.ownerBusiness),
        permissionToClaim: cleanString(page.permission_to_claim_to_business) || null,
        businessObjectAssetTypeVariant: variant,
        variant,
        isMixedPermission: typeof page.page_asset_claiming_is_mixed_permission_in_target_business === 'boolean'
          ? page.page_asset_claiming_is_mixed_permission_in_target_business
          : null,
        isUnowned: matchedHop2?.isUnowned ?? null,
        profilePictureUri: cleanString(page.profilePirctureURI) || cleanString(page.profilePictureURI) || ''
      }
    };
  }

  async function handleClaimBmPage({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const bmId = input?.bmId ?? context.bmId;
    const profileId = cleanString(input?.profileId);
    const pageInternalId = cleanString(input?.pageInternalId);
    if (!isNumericId(bmId) || !isNumericId(profileId) || !isNumericId(pageInternalId) || input?.dualIdVerified !== true) {
      return normalizeTransportFailure({
        operation: 'claimBmPage',
        stage: 'dual-id-unverified',
        method: 'POST',
        code: 'INVALID_INPUT',
        message: '认领公共主页前必须完成有效的双 ID 五项互证'
      });
    }

    const res = await callBizGraphql({
      friendlyName: contract.graphql?.friendlyName,
      docId: contract.graphql?.docId,
      variables: {
        businessID: bmId,
        pageID: pageInternalId,
        claimingEntryPoint: 'BIZWEB_SETTINGS',
        igAuthCode: '',
        igOIDCToken: '',
        shouldRemoveDirectUsersBeforeClaiming: 'KEEP',
        selectedFBUserID: null,
        isMMAPageTransfer: false,
        qplJoinID: buildQplJoinId(input)
      },
      bmId,
      cometReq: BIZ_PAGES_COMET_REQ,
      crn: BIZ_PAGES_CRN,
      signal,
      contract,
      onAuthFailure,
      operation: 'claimBmPage',
      input,
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    const dataRoot = res.data?.data;
    let payload = isPlainObject(dataRoot)
      ? (dataRoot.business_settings_claim_page ?? dataRoot.bizkit_settings_claim_page ?? dataRoot.claim_page ?? dataRoot.page_claim)
      : null;
    if (!isPlainObject(payload) && isPlainObject(dataRoot)) {
      const claimKeys = Object.keys(dataRoot).filter(k => /claim/i.test(k) && isPlainObject(dataRoot[k]));
      if (claimKeys.length === 1) {
        payload = dataRoot[claimKeys[0]];
      }
    }

    if (
      !isPlainObject(payload) ||
      !verifyEchoedPageAndBm(payload, {
        pageInternalId,
        bmId,
        bmKeys: ['ownerBusiness', 'owner_business', 'business_id', 'business']
      })
    ) {
      return normalizeTransportFailure({
        operation: 'claimBmPage',
        stage: 'missing-ack',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '认领公共主页回执缺少明确确认字段，结果待核验，重试前请先回查'
      });
    }

    const status = cleanString(
      payload.claim_status || payload.approval_status || payload.request_status || payload.status
    ).toUpperCase();
    if (
      ['PENDING', 'PENDING_APPROVAL', 'REQUESTED', 'WAITING_APPROVAL'].includes(status) ||
      payload.is_pending === true ||
      payload.pending_approval === true ||
      payload.requires_approval === true
    ) {
      return {
        ok: true,
        data: {
          bmId,
          profileId,
          pageInternalId,
          outcome: 'pending_approval',
          acknowledged: true
        }
      };
    }

    const ownerBmId = toNumericString(
      payload.page?.ownerBusiness?.id ??
      payload.page?.owner_business?.id ??
      payload.ownerBusiness?.id ??
      payload.owner_business?.id ??
      payload.business?.id
    );
    if (
      payload.claimed === true ||
      payload.is_claimed === true ||
      payload.is_success === true ||
      payload.success === true ||
      ['CLAIMED', 'APPROVED', 'COMPLETED', 'OWNED'].includes(status) ||
      ownerBmId === bmId
    ) {
      return {
        ok: true,
        data: {
          bmId,
          profileId,
          pageInternalId,
          outcome: 'claimed',
          acknowledged: true
        }
      };
    }

    return normalizeTransportFailure({
      operation: 'claimBmPage',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '认领公共主页回执缺少明确确认字段，结果待核验，重试前请先回查'
    });
  }

  async function handleRequestBmPageAccess({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const bmId = input?.bmId ?? context.bmId;
    const profileId = cleanString(input?.profileId);
    const pageInternalId = cleanString(input?.pageInternalId);
    if (!isNumericId(bmId) || !isNumericId(profileId) || !isNumericId(pageInternalId) || input?.dualIdVerified !== true) {
      return normalizeTransportFailure({
        operation: 'requestBmPageAccess',
        stage: 'dual-id-unverified',
        method: 'POST',
        code: 'INVALID_INPUT',
        message: '申请公共主页访问权限前必须完成有效的双 ID 五项互证'
      });
    }

    const variant = cleanString(input?.variant ?? input?.businessObjectAssetTypeVariant);
    const mapped = resolvePermittedTaskIds({
      variant,
      permissionKeys: input?.permissionKeys ?? input?.taskKeys,
      constants: contract?.constants
    });
    if (!mapped.ok) {
      return normalizeTransportFailure({
        operation: 'requestBmPageAccess',
        stage: 'invalid-task-mapping',
        method: 'POST',
        code: 'INVALID_INPUT',
        message: mapped.message
      });
    }

    const gate = await verifyScopeAndGate({
      operation: 'requestBmPageAccess',
      input,
      context,
      signal,
      beforeSend,
      bound
    });
    if (!gate.ok) return gate;

    const res = await callBizGraphql({
      friendlyName: contract.graphql?.friendlyName,
      docId: contract.graphql?.docId,
      variables: {
        input: {
          actor_id: gate.accountId,
          client_mutation_id: cleanString(input?.clientMutationId) || String(++bizReqSeq),
          page_id: pageInternalId,
          permitted_task_ids: mapped.taskIds,
          requesting_business_id: bmId,
          should_skip_primary_page_check: true
        }
      },
      bmId,
      cometReq: BIZ_PAGES_COMET_REQ,
      crn: BIZ_PAGES_CRN,
      signal,
      contract,
      onAuthFailure,
      operation: 'requestBmPageAccess',
      input,
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    const payload = res.data?.data?.business_settings_request_page_access;
    if (
      !isPlainObject(payload) ||
      !verifyEchoedPageAndBm(payload, {
        pageInternalId,
        bmId,
        bmKeys: ['requesting_business_id', 'business_id', 'business']
      })
    ) {
      return normalizeTransportFailure({
        operation: 'requestBmPageAccess',
        stage: 'missing-ack',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '申请公共主页访问权限回执缺少明确审批状态，结果待核验，重试前请先回查'
      });
    }

    const status = cleanString(
      payload.request_status || payload.approval_status || payload.access_status || payload.status || payload.result
    ).toUpperCase();
    if (
      ['PENDING', 'PENDING_APPROVAL', 'REQUESTED', 'WAITING_APPROVAL'].includes(status) ||
      payload.is_pending === true ||
      payload.pending_approval === true ||
      payload.requires_approval === true ||
      (payload.is_auto_approved === false && (Boolean(payload.request_id || payload.id) || payload.success === true || payload.is_success === true))
    ) {
      return {
        ok: true,
        data: {
          bmId,
          profileId,
          pageInternalId,
          variant,
          permittedTaskIds: mapped.taskIds,
          outcome: 'pending_approval',
          acknowledged: true
        }
      };
    }

    if (
      ['APPROVED', 'AUTO_APPROVED', 'GRANTED', 'COMPLETED'].includes(status) ||
      payload.is_auto_approved === true ||
      payload.auto_approved === true ||
      payload.approved === true
    ) {
      return {
        ok: true,
        data: {
          bmId,
          profileId,
          pageInternalId,
          variant,
          permittedTaskIds: mapped.taskIds,
          outcome: 'approved',
          acknowledged: true
        }
      };
    }

    return normalizeTransportFailure({
      operation: 'requestBmPageAccess',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '申请公共主页访问权限回执缺少明确审批状态，结果待核验，重试前请先回查'
    });
  }

  const bmAdAccountWriteTransport = createBmAdAccountWriteTransport({
    callBizGraphql,
    callAdsGraph,
    resolveToken,
    verifyScopeAndGate,
    normalizeTransportFailure,
    isNumericId,
    cleanString,
    failure
  });

  return async function bmSessionTransport({ operation, input = {}, context = {}, signal, beforeSend, onProgress, contract }) {
    const method = contract?.method ?? (['listBusinesses', 'readSelfBusinessUsers', 'listBmPeopleAndInvites', 'listBmAdAccounts', 'readBmInvitation', 'resolveBmPage'].includes(operation) ? 'GET' : 'POST');
    try {
      if (!BM_SESSION_OPERATIONS.has(operation)) {
        return failure('CONTRACT_UNCONFIGURED', '契约未配置');
      }
      const bound = {
        accountId: context?.accountId ?? null,
        revision: revision()
      };
      const onAuthFailure = () => {
        clearSelfBusinessUsersCache();
        sessionProvider.invalidate?.(bound.accountId, context?.bmId);
      };
      const args = { input, context, contract, signal, beforeSend, onProgress, onAuthFailure, bound };

      let result;
      switch (operation) {
        case 'listBusinesses':
          result = await handleListBusinesses(args);
          break;
        case 'readSelfBusinessUsers':
          result = await handleReadSelfBusinessUsers(args);
          break;
        case 'listBmPeopleAndInvites':
          result = await handleListBmPeopleAndInvites(args);
          break;
        case 'listBmAdAccounts':
          result = await handleListBmAdAccounts(args);
          break;
        case 'readBmInvitation':
          result = await handleReadBmInvitation(args);
          break;
        case 'acceptBmInvitation':
          result = await handleAcceptBmInvitation(args);
          break;
        case 'inviteBmMember':
          result = await handleInviteBmMember(args);
          break;
        case 'removeBmMember':
          result = await handleRemoveBmMember(args);
          break;
        case 'cancelBmInvite':
          result = await handleCancelBmInvite(args);
          break;
        case 'removeBmAdAccount':
          result = await handleRemoveBmAdAccount(args);
          break;
        case 'requestBmAdAccountAccess':
          result = await bmAdAccountWriteTransport.handleRequestBmAdAccountAccess(args);
          break;
        case 'claimBmAdAccount':
          result = await bmAdAccountWriteTransport.handleClaimBmAdAccount(args);
          break;
        case 'resolveBmPage':
          result = await handleResolveBmPage(args);
          break;
        case 'claimBmPage':
          result = await handleClaimBmPage(args);
          break;
        case 'requestBmPageAccess':
          result = await handleRequestBmPageAccess(args);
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
