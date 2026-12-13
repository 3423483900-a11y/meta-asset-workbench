import { openBatchQueue } from '../batch-queue.mjs';
import { requiredContracts } from '../contract-adapter.mjs';
import { createPageAdminRemovalController } from './page-admin-removal.mjs';
import { parseNumericIdList } from './id-list.mjs';
import { createChallengeRetriggerHandler } from './two-step-queue-helper.mjs';

export { parseNumericIdList };
import { derivePersonalContext } from '../session.mjs';
import { createRememberedPasswordStore } from '../transports/password-envelope.mjs';
import { assertFiveWayAssetIdentity } from '../transports/session-base.mjs';
import { createBudgetYielder } from '../task-scheduler.mjs';

const numericId = value => typeof value === 'string' && /^\d+$/.test(value);
const sessionAuthRuntime = new WeakMap();

function createAuthRuntimeBag() {
  return {
    ephemeralPasswords: new Map(),
    lockedChallengeBatchIds: new Set(),
    activeChallengeBatchIds: new Set(),
    pendingVerifiedPageKeyByBatch: new Map(),
    activeReauthedPageKey: null,
    switchedToPageProfile: false,
    switchedForRoster: false,
    restoringPersonalProfile: false,
    authQueue: null,
    subscribedQueues: new WeakSet()
  };
}

const GLOBAL_STOP_CODES = new Set([
  'AUTH_MISSING',
  'AUTH_EXPIRED',
  'IDENTITY_UNVERIFIED',
  'LOGIN_REQUIRED',
  'RATE_LIMITED',
  'SECURITY_CHALLENGE'
]);

const RESERVED_FB_PATHS = new Set([
  'login',
  'reg',
  'recover',
  'settings',
  'groups',
  'pages',
  'business',
  'ads',
  'adsmanager',
  'events',
  'marketplace',
  'watch',
  'gaming',
  'friends',
  'messages',
  'notifications',
  'bookmarks',
  'help',
  'policies',
  'privacy',
  'checkpoint',
  'cookie',
  'legal',
  'share',
  'sharer.php',
  'photo',
  'photo.php',
  'story.php',
  'permalink.php',
  'reel',
  'reels',
  'search'
]);

const ALLOWED_FB_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
  'mbasic.facebook.com'
]);

const USERNAME_RE = /^[a-zA-Z0-9._-]{3,80}$/;

export const PAGE_AUTH_MAX_TARGETS = 5;
export const PAGE_AUTH_MAX_ITEMS = 15;
export const PAGE_AUTH_DELAY_RANGE = Object.freeze([5000, 12000]);
export const PAGE_AUTH_DEFAULT_PERMISSION_LABEL = '全部管理权限';
export const PAGE_AUTH_DEFAULT_PERMISSIONS = Object.freeze(['FULL_CONTROL']);
export const PAGE_PROFILE_ACCESS_SETTINGS_URL = 'https://www.facebook.com/settings?tab=profile_access';
const PAGE_SECURITY_CHALLENGE_MSG = '需要完成账号安全验证，已暂停待发任务，请完成安全验证后恢复';
const PAGE_SECURITY_CHALLENGE_IN_DRAWER_MSG = '需要完成账号安全验证，已暂停待发任务，请在弹出的验证窗口输入验证码完成核验';
export const PAGE_AUDIT_LOG_KEY_PREFIX = 'page.audit.v1.';
export const PAGE_AUDIT_LOG_MAX_ENTRIES = 200;
export const PAGE_AUDIT_ACTION_LABELS = Object.freeze({
  page_auth: '批量个人授权',
  cancel_page_invite: '撤销待处理授权'
});
export const PAGE_AUDIT_STATUS_LABELS = Object.freeze({
  invited: '已邀请，待接受',
  cancelled: '已撤销',
  failed: '失败',
  paused: '安全熔断暂停',
  unknown: '结果待核验'
});

function classifyFailure(response) {
  let kind = 'unknown';
  if (GLOBAL_STOP_CODES.has(response?.code)) kind = 'global-error';
  else if (response?.code === 'RESULT_UNKNOWN') kind = 'unknown';
  else if (
    response?.code === 'INVALID_INPUT' ||
    response?.code === 'TARGET_BLOCKED' ||
    response?.code === 'ITEM_FAILED' ||
    response?.code === 'SELF_REMOVAL_BLOCKED' ||
    response?.code === 'INVITE_NOT_CANCELLABLE'
  ) {
    kind = 'item-error';
  }
  return {
    kind,
    reason: response?.message || '操作失败',
    retryAt: response?.retryAt
  };
}

/**
 * Parse and deduplicate Page bulk-auth targets:
 * - Numeric UID (e.g. 88001)
 * - https://www.facebook.com/profile.php?id=<UID>
 * - https://www.facebook.com/<username>
 * Enforces max 5 unique targets per batch.
 */
export function parsePageAuthTargets(text) {
  const tokens = String(text ?? '')
    .split(/[\s,，;；]+/)
    .map(item => item.trim())
    .filter(Boolean);

  const targets = [];
  const invalid = [];
  const seenKeys = new Set();
  let duplicateCount = 0;

  for (const raw of tokens) {
    if (numericId(raw)) {
      const canonicalKey = `uid:${raw}`;
      if (seenKeys.has(canonicalKey)) {
        duplicateCount += 1;
        continue;
      }
      seenKeys.add(canonicalKey);
      targets.push(
        Object.freeze({
          raw,
          kind: 'uid',
          canonicalKey,
          uid: raw,
          username: null,
          lookupTarget: raw,
          display: `UID ${raw}`
        })
      );
      continue;
    }

    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      if (!invalid.includes(raw)) invalid.push(raw);
      continue;
    }

    const hostname = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:' ||
      !ALLOWED_FB_HOSTS.has(hostname) ||
      parsed.port !== '' ||
      parsed.username !== '' ||
      parsed.password !== ''
    ) {
      if (!invalid.includes(raw)) invalid.push(raw);
      continue;
    }

    const cleanPath = parsed.pathname.replace(/^\/+|\/+$/g, '');
    if (!cleanPath) {
      if (!invalid.includes(raw)) invalid.push(raw);
      continue;
    }

    if (cleanPath.toLowerCase() === 'profile.php') {
      const uid = parsed.searchParams.get('id')?.trim() || '';
      if (!numericId(uid)) {
        if (!invalid.includes(raw)) invalid.push(raw);
        continue;
      }
      const canonicalKey = `uid:${uid}`;
      if (seenKeys.has(canonicalKey)) {
        duplicateCount += 1;
        continue;
      }
      seenKeys.add(canonicalKey);
      targets.push(
        Object.freeze({
          raw,
          kind: 'profile_url',
          canonicalKey,
          uid,
          username: null,
          lookupTarget: uid,
          display: `UID ${uid}`
        })
      );
      continue;
    }

    if (cleanPath.includes('/')) {
      if (!invalid.includes(raw)) invalid.push(raw);
      continue;
    }

    if (numericId(cleanPath)) {
      const canonicalKey = `uid:${cleanPath}`;
      if (seenKeys.has(canonicalKey)) {
        duplicateCount += 1;
        continue;
      }
      seenKeys.add(canonicalKey);
      targets.push(
        Object.freeze({
          raw,
          kind: 'profile_url',
          canonicalKey,
          uid: cleanPath,
          username: null,
          lookupTarget: cleanPath,
          display: `UID ${cleanPath}`
        })
      );
      continue;
    }

    const usernameLower = cleanPath.toLowerCase();
    if (RESERVED_FB_PATHS.has(usernameLower) || !USERNAME_RE.test(cleanPath)) {
      if (!invalid.includes(raw)) invalid.push(raw);
      continue;
    }

    const canonicalKey = `username:${usernameLower}`;
    if (seenKeys.has(canonicalKey)) {
      duplicateCount += 1;
      continue;
    }
    seenKeys.add(canonicalKey);
    targets.push(
      Object.freeze({
        raw,
        kind: 'username_url',
        canonicalKey,
        uid: null,
        username: cleanPath,
        lookupTarget: `https://www.facebook.com/${cleanPath}`,
        display: `@${cleanPath}`
      })
    );
  }

  if (targets.length > PAGE_AUTH_MAX_TARGETS) {
    return {
      ok: false,
      code: 'MAX_TARGETS_EXCEEDED',
      targets: [],
      invalid,
      duplicateCount,
      maxTargets: PAGE_AUTH_MAX_TARGETS,
      message: `单次最多仅支持添加 ${PAGE_AUTH_MAX_TARGETS} 个受权人（当前去重后 ${targets.length} 个），请删减后重试。`
    };
  }

  return {
    ok: true,
    targets: Object.freeze(targets),
    invalid: Object.freeze(invalid),
    duplicateCount,
    maxTargets: PAGE_AUTH_MAX_TARGETS,
    message: targets.length
      ? `已解析 ${targets.length} 个受权人${duplicateCount ? `（去重 ${duplicateCount} 个）` : ''}${invalid.length ? `，另有 ${invalid.length} 项格式无效` : ''}`
      : '请输入至少 1 个受权人 UID 或 Facebook 个人主页链接'
  };
}

function sanitizeAuditText(value, sensitiveSecrets = []) {
  let text = String(value ?? '').trim();
  if (!text) return '';
  for (const secret of sensitiveSecrets) {
    if (typeof secret === 'string' && secret.length > 0 && text.includes(secret)) {
      text = text.split(secret).join('[REDACTED]');
    }
  }
  text = text
    .replace(/#PWD_BROWSER:\d+:\d+:[^\s]*/g, '[REDACTED]')
    .replace(/\bEAA[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]')
    .replace(/\bc_user\s*=\s*\d+/gi, 'c_user=[REDACTED]')
    .replace(/\bxs=[^\s;]+/gi, 'xs=[REDACTED]')
    .replace(/Authorization\s*:\s*Bearer\s+[^\s]+/gi, 'Authorization: Bearer [REDACTED]')
    .replace(/\b(fb_dtsg|lsd|access_token)\s*=\s*[^\s&;]+/gi, '$1=[REDACTED]');
  return text.slice(0, 240);
}

/**
 * Pure local sanitized permission-change audit log store isolated by `mode + accountId`.
 * Zero passwords, zero cookies/tokens, zero external network dependencies.
 */
export function createPageAuditLogStore({
  storage = globalThis.localStorage,
  mode,
  accountId,
  clock = { now: () => Date.now() }
} = {}) {
  const validScope = ['live', 'fixture'].includes(mode) && numericId(accountId);
  const key = validScope ? `${PAGE_AUDIT_LOG_KEY_PREFIX}${mode}.${accountId}` : null;

  function readAll() {
    if (!key || !storage || typeof storage.getItem !== 'function') return [];
    try {
      const raw = storage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeAll(entries) {
    if (!key || !storage || typeof storage.setItem !== 'function') return false;
    try {
      storage.setItem(key, JSON.stringify(entries.slice(0, PAGE_AUDIT_LOG_MAX_ENTRIES)));
      return true;
    } catch {
      return false;
    }
  }

  return {
    key,
    list({ query = '', status = 'all', action = 'all' } = {}) {
      const all = readAll();
      const q = String(query ?? '').trim().toLowerCase();
      const statusFilter = String(status ?? 'all').trim();
      const actionFilter = String(action ?? 'all').trim();
      return all.filter(entry => {
        if (statusFilter && statusFilter !== 'all' && entry.status !== statusFilter) {
          return false;
        }
        if (actionFilter && actionFilter !== 'all' && entry.action !== actionFilter) {
          return false;
        }
        if (!q) return true;
        return [
          entry.pageName,
          entry.pageInternalId,
          entry.profileId,
          entry.targetSummary,
          entry.action,
          entry.actionLabel,
          entry.permissionLabel,
          entry.statusLabel,
          entry.reason
        ].some(field => String(field ?? '').toLowerCase().includes(q));
      });
    },
    append(entry = {}, { sensitiveSecrets = [] } = {}) {
      if (!key) return null;
      const action = sanitizeAuditText(entry.action || 'page_auth', sensitiveSecrets) || 'page_auth';
      const defaultActionLabel = PAGE_AUDIT_ACTION_LABELS[action] || '批量个人授权';
      const defaultPermissionLabel = action === 'cancel_page_invite' ? '—' : PAGE_AUTH_DEFAULT_PERMISSION_LABEL;
      const sanitized = {
        id: sanitizeAuditText(entry.id || globalThis.crypto?.randomUUID?.() || `${clock.now()}-${Math.random()}`, sensitiveSecrets),
        timestamp: Number.isSafeInteger(entry.timestamp) ? entry.timestamp : clock.now(),
        mode,
        accountId,
        action,
        actionLabel: sanitizeAuditText(entry.actionLabel || defaultActionLabel, sensitiveSecrets),
        pageInternalId: numericId(entry.pageInternalId) ? entry.pageInternalId : '',
        profileId: numericId(entry.profileId) ? entry.profileId : '',
        pageName: sanitizeAuditText(entry.pageName || '', sensitiveSecrets),
        targetSummary: sanitizeAuditText(entry.targetSummary || '', sensitiveSecrets),
        permissionLabel: sanitizeAuditText(entry.permissionLabel ?? defaultPermissionLabel, sensitiveSecrets),
        status: sanitizeAuditText(entry.status || 'unknown', sensitiveSecrets),
        statusLabel: sanitizeAuditText(entry.statusLabel || '结果待核验', sensitiveSecrets),
        reason: sanitizeAuditText(entry.reason || '', sensitiveSecrets)
      };
      const current = readAll();
      current.unshift(sanitized);
      writeAll(current);
      return sanitized;
    },
    clear() {
      if (!key || !storage || typeof storage.removeItem !== 'function') return false;
      try {
        storage.removeItem(key);
        return true;
      } catch {
        return false;
      }
    }
  };
}

function hasPersistedStorageBatch(storage, prefix) {
  if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function') return false;
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (typeof key === 'string' && key.startsWith(prefix) && key !== `${prefix}ids`) {
      return true;
    }
  }
  return false;
}

async function hasPersistedAreaBatch(prefix, area = globalThis.chrome?.storage?.local) {
  if (!area || typeof area.get !== 'function') return false;
  const indexKey = `${prefix}ids`;
  try {
    const stored = (await area.get(indexKey))?.[indexKey];
    return Array.isArray(stored) && stored.length > 0;
  } catch {
    return false;
  }
}

function normalizePageRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pageInternalId = numericId(raw.pageInternalId)
    ? raw.pageInternalId
    : (numericId(raw.id) ? raw.id : null);
  if (!pageInternalId) return null;
  const profileId = numericId(raw.profileId)
    ? raw.profileId
    : (numericId(raw.additional_profile_id) ? raw.additional_profile_id : null);
  const ownerBmId = numericId(raw.ownerBmId)
    ? raw.ownerBmId
    : (numericId(raw.business?.id) ? raw.business.id : null);
  const ownerBmName = typeof raw.ownerBmName === 'string'
    ? raw.ownerBmName
    : (typeof raw.business?.name === 'string' ? raw.business.name : '');

  const isPublished = typeof raw.isPublished === 'boolean' ? raw.isPublished : null;
  const canPost = typeof raw.canPost === 'boolean' ? raw.canPost : null;
  const isPermanentlyClosed = typeof raw.isPermanentlyClosed === 'boolean' ? raw.isPermanentlyClosed : null;
  const adsEligibility = raw.adsEligibility ?? null;
  const adsEligibilityReason = typeof raw.adsEligibilityReason === 'string' ? raw.adsEligibilityReason.trim() : '';

  // Strip any access_token / credentials unconditionally.
  return Object.freeze({
    pageInternalId,
    profileId,
    name: typeof raw.name === 'string' ? raw.name.trim() : '',
    category: typeof raw.category === 'string' ? raw.category.trim() : '',
    ownerBmId,
    ownerBmName: ownerBmName.trim(),
    tasks: Object.freeze(Array.isArray(raw.tasks) ? raw.tasks.filter(t => typeof t === 'string' && t.trim()) : []),
    isPublished,
    verificationStatus: raw.verificationStatus ?? null,
    canPost,
    isPermanentlyClosed,
    adsEligibility,
    adsEligibilityReason,
    assetType: 'page'
  });
}

function mergePageAdsEligibility(page, restriction) {
  if (!restriction || typeof restriction !== 'object') return page;
  const status = typeof restriction.status === 'string' ? restriction.status : '';
  const isRestricted =
    restriction.isRestricted === true ||
    status === 'VANILLA_RESTRICTED' ||
    status === 'APPEAL_TIMEOUT' ||
    status === 'APPEAL_REJECTED';
  if (isRestricted) {
    const details = [status, restriction.restrictionType].filter(Boolean).join(' · ');
    return Object.freeze({
      ...page,
      adsEligibility: 'restricted',
      adsEligibilityReason: details ? `业务支持中心受限：${details}` : '业务支持中心标记广告投放受限'
    });
  }
  const hasNegativeBaseline =
    page.adsEligibility === 'unpublished' ||
    page.adsEligibility === 'no-ad-permission' ||
    page.isPublished === false ||
    page.isPermanentlyClosed === true;
  if (!hasNegativeBaseline && restriction.isRestricted === false && status === 'NOT_RESTRICTED') {
    return Object.freeze({
      ...page,
      adsEligibility: 'eligible',
      adsEligibilityReason: page.adsEligibilityReason || '业务支持中心核验：未受限（NOT_RESTRICTED）'
    });
  }
  return page;
}

function cleanRosterString(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed && trimmed !== 'undefined' ? trimmed : '';
}

function normalizeRosterAdmin(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const adminOrInviteeId = cleanRosterString(raw.adminOrInviteeId ?? raw.admin_or_invitee_id) || null;
  const userId = cleanRosterString(raw.userId ?? raw.user?.id) || null;
  const id = cleanRosterString(raw.id) || adminOrInviteeId || userId;
  if (!id) return null;

  const permissions = Array.isArray(raw.permissions)
    ? raw.permissions.filter(p => typeof p === 'string' && p.trim()).map(p => p.trim())
    : [];

  const isVisibleAdmin =
    typeof raw.isVisibleAdmin === 'boolean'
      ? raw.isVisibleAdmin
      : (typeof raw.is_visible_admin === 'boolean' ? raw.is_visible_admin : null);
  const isCurrentViewer =
    typeof raw.isCurrentViewer === 'boolean'
      ? raw.isCurrentViewer
      : (typeof raw.is_current_viewer === 'boolean' ? raw.is_current_viewer : null);
  const isPendingRemoval = Boolean(raw.isPendingRemoval ?? raw.is_pending_removal);
  const canModifyAccessLevel =
    typeof raw.canModifyAccessLevel === 'boolean'
      ? raw.canModifyAccessLevel
      : (typeof raw.can_modify_access_level === 'boolean' ? raw.can_modify_access_level : null);
  const canViewerRemoveAdmin =
    typeof raw.canViewerRemoveAdmin === 'boolean'
      ? raw.canViewerRemoveAdmin
      : (typeof raw.can_viewer_remove_admin === 'boolean' ? raw.can_viewer_remove_admin : null);
  const isMmaAdminUser =
    typeof raw.isMmaAdminUser === 'boolean'
      ? raw.isMmaAdminUser
      : (typeof raw.is_mma_admin_user === 'boolean' ? raw.is_mma_admin_user : null);

  return Object.freeze({
    id,
    adminOrInviteeId,
    userId,
    name: cleanRosterString(raw.name ?? raw.user?.name ?? raw.admin_profile?.name),
    adminType: cleanRosterString(raw.adminType ?? raw.admin_type) || null,
    permissions: Object.freeze(permissions),
    isVisibleAdmin,
    isCurrentViewer,
    isPendingRemoval,
    canModifyAccessLevel,
    canViewerRemoveAdmin,
    isMmaAdminUser
  });
}

function normalizeRosterPendingInvite(raw) {
  if (!raw || typeof raw !== 'object') return null;
  // Never fallback inviteId to inviteeId or admin_or_invitee_id.
  const inviteId =
    cleanRosterString(raw.inviteId) ||
    cleanRosterString(raw.profile_admin_invite_id) ||
    cleanRosterString(raw.id) ||
    null;
  const cancellable = Boolean(inviteId) && raw.cancellable !== false;
  let cannotCancelReason = '';
  if (!inviteId) {
    cannotCancelReason = '缺少可用的取消邀请标识（profile_admin_invite_id / inviteId），禁止以受邀人 UID 替代撤销';
  } else if (raw.cancellable === false) {
    cannotCancelReason = '当前邀请类型不支持撤销';
  }

  const permissions = Array.isArray(raw.permissions)
    ? raw.permissions.filter(p => typeof p === 'string' && p.trim()).map(p => p.trim())
    : [];

  return Object.freeze({
    inviteId,
    cancellable,
    cannotCancelReason,
    container: cleanRosterString(raw.container) || 'outgoing_core_app_admin_invites',
    inviteeId: cleanRosterString(raw.inviteeId ?? raw.invitee_id ?? raw.admin_profile?.id ?? raw.invitee?.id) || null,
    inviteeName: cleanRosterString(raw.inviteeName ?? raw.invitee_name ?? raw.admin_profile?.name ?? raw.invitee?.name ?? raw.name),
    permissions: Object.freeze(permissions),
    status: cleanRosterString(raw.status) || 'PENDING'
  });
}

function normalizeRosterBusiness(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = numericId(raw.id) ? raw.id : null;
  if (!id) return null;
  const permittedTaskNames = Array.isArray(raw.permittedTaskNames ?? raw.permitted_task_names)
    ? (raw.permittedTaskNames ?? raw.permitted_task_names).filter(t => typeof t === 'string' && t.trim()).map(t => t.trim())
    : [];
  return Object.freeze({
    id,
    name: cleanRosterString(raw.name),
    ...(permittedTaskNames.length ? { permittedTaskNames: Object.freeze(permittedTaskNames) } : {})
  });
}

/**
 * Create the V2 Page Management domain controller.
 * Starts blank with zero automatic requests until updatePages() is called.
 */
export function createPageWorkbench({
  session = null,
  adapter = null,
  adapterForPersonal = null,
  context,
  sessionSignal,
  storage = globalThis.localStorage,
  storageArea = globalThis.chrome?.storage?.local,
  locks = globalThis.window?.navigator?.locks,
  clock = { now: () => Date.now(), setTimeout: (fn, d) => globalThis.setTimeout(fn, d), clearTimeout: id => globalThis.clearTimeout(id) },
  random = Math.random,
  opsQueue = null,
  openVerificationDrawer = null,
  reportLoadedCounts = null,
  onChange = null
} = {}) {
  const listeners = new Set();
  if (typeof onChange === 'function') listeners.add(onChange);

  let authQueueEntry = null;

  // Ephemeral in-memory password & 2FA/profile runtime state shared per sessionSignal
  // so hydrateOpsQueues() and mount() share the exact same in-memory runtime bag.
  let authRuntime;
  if (sessionSignal) {
    authRuntime = sessionAuthRuntime.get(sessionSignal);
    if (!authRuntime) {
      authRuntime = createAuthRuntimeBag();
      sessionAuthRuntime.set(sessionSignal, authRuntime);
    }
  } else {
    authRuntime = createAuthRuntimeBag();
  }
  const {
    ephemeralPasswords,
    lockedChallengeBatchIds,
    activeChallengeBatchIds,
    pendingVerifiedPageKeyByBatch
  } = authRuntime;
  const planSecrets = new WeakMap();

  const auditStore = createPageAuditLogStore({
    storage,
    mode: context?.mode ?? session?.context?.mode,
    accountId: context?.accountId ?? session?.context?.accountId,
    clock
  });

  const rememberedStore = createRememberedPasswordStore({
    storageArea,
    accountId: context?.accountId ?? session?.context?.accountId
  });

  const state = {
    loaded: false,
    loading: false,
    lastScope: null,
    pages: [],
    selectedIds: new Set(),
    searchText: '',
    statusMessage: '默认保持留白与零自动请求，请点击右上角「更新」选择拉取范围。',
    progress: null,
    authStepProgress: null
  };

  let updateGeneration = 0;

  sessionSignal?.addEventListener(
    'abort',
    () => {
      updateGeneration += 1;
      ephemeralPasswords.clear();
      lockedChallengeBatchIds.clear();
      activeChallengeBatchIds.clear();
      pendingVerifiedPageKeyByBatch.clear();
      authRuntime.activeReauthedPageKey = null;
      authRuntime.switchedToPageProfile = false;
      authRuntime.switchedForRoster = false;
      authRuntime.authQueue = null;
    },
    { once: true }
  );

  function notify() {
    for (const listener of [...listeners]) {
      try {
        listener(snapshot());
      } catch {
        // Keep controller resilient against UI listener errors.
      }
    }
  }

  function resolvePersonalScope() {
    const personalContext = session?.contextForPersonal
      ? session.contextForPersonal()
      : derivePersonalContext(context);
    if (!personalContext) {
      return {
        ok: false,
        code: 'IDENTITY_UNVERIFIED',
        message: '请先核实当前 FB 账号会话上下文'
      };
    }
    const personalAdapter = session?.adapterForPersonal
      ? session.adapterForPersonal()
      : typeof adapterForPersonal === 'function'
        ? adapterForPersonal()
        : adapter;
    if (!personalAdapter) {
      return {
        ok: false,
        code: 'IDENTITY_UNVERIFIED',
        message: '当前账号缺少个人主页传输适配器'
      };
    }
    return { ok: true, context: personalContext, adapter: personalAdapter };
  }

  async function restorePersonalProfileBestEffort() {
    if (authRuntime.restoringPersonalProfile || sessionSignal?.aborted) return;
    const scope = resolvePersonalScope();
    if (!scope.ok) return;
    const accountId = scope.context?.accountId;
    if (!numericId(accountId)) return;
    if (scope.adapter.availability && !scope.adapter.availability('switchPageProfile')?.ok) return;
    authRuntime.restoringPersonalProfile = true;
    try {
      await scope.adapter.execute(
        'switchPageProfile',
        { profileId: accountId, restorePersonal: true },
        scope.context,
        { signal: sessionSignal }
      );
    } catch {
      // Best-effort restore: never alter finished/abandoned batch status on failure.
    } finally {
      authRuntime.restoringPersonalProfile = false;
    }
  }

  function isBatchSecurityChallengePaused(batch) {
    if (!batch || batch.status !== 'paused') return false;
    if (activeChallengeBatchIds.has(batch.id)) return true;
    if (Array.isArray(batch.items) && batch.items.some(row => row.retryableChallenge === true)) return true;
    if (opsQueue?.getActiveChallenge?.(batch.id)) return true;
    const reason = String(batch.reason ?? '');
    return (
      reason === PAGE_SECURITY_CHALLENGE_MSG ||
      reason.includes('2136001') ||
      reason.includes('安全验证')
    );
  }

  function getAuthBatchesSnapshot() {
    const direct = authQueueEntry?.queue?.snapshot?.()?.batches ?? authRuntime.authQueue?.snapshot?.()?.batches;
    if (Array.isArray(direct) && direct.length > 0) return direct;
    const opsEntries = opsQueue?.snapshot?.()?.entries;
    if (Array.isArray(opsEntries)) {
      const fromOps = opsEntries
        .filter(entry => entry?.kind === 'page_auth' && entry?.batch)
        .map(entry => entry.batch);
      if (fromOps.length > 0) return fromOps;
    }
    return Array.isArray(direct) ? direct : [];
  }

  function hasRunningAuthBatch() {
    return getAuthBatchesSnapshot().some(batch => batch?.status === 'running');
  }

  function hasRunningOrChallengePausedAuthBatch() {
    return getAuthBatchesSnapshot().some(
      batch =>
        batch?.status === 'running' ||
        (batch?.status === 'paused' &&
          !lockedChallengeBatchIds.has(batch.id) &&
          isBatchSecurityChallengePaused(batch))
    );
  }

  function checkActiveIdentityAndPlatform(scope, execCtx) {
    if (sessionSignal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换，已暂停主页授权批次' };
    }
    if (
      session &&
      (!session.context ||
        session.context.accountId !== execCtx.accountId ||
        session.context.mode !== execCtx.mode)
    ) {
      return {
        ok: false,
        code: 'IDENTITY_UNVERIFIED',
        message: '当前登录 FB 账号已切换，已熔断暂停主页授权批次，请重新核验'
      };
    }
    const stop = scope.adapter.platformStops?.current?.();
    if (stop) {
      return {
        ok: false,
        code: stop.code || 'PLATFORM_PAUSED',
        message: stop.message || '当前账号触发平台暂停，已暂停主页授权批次'
      };
    }
    return { ok: true };
  }

  function recordAuditForItem(item, { status, statusLabel, reason, sensitiveSecrets = [] }) {
    auditStore.append(
      {
        action: 'page_auth',
        actionLabel: '批量个人授权',
        pageInternalId: item.pageInternalId,
        profileId: item.profileId || '',
        pageName: item.pageName || '',
        targetSummary: item.targetSummary || item.targetDisplay || `UID ${item.targetUserId}`,
        permissionLabel: item.permissionLabel || PAGE_AUTH_DEFAULT_PERMISSION_LABEL,
        status,
        statusLabel,
        reason
      },
      { sensitiveSecrets }
    );
    notify();
  }

  async function resolveBatchPassword(item) {
    const mem = item.authSessionId ? ephemeralPasswords.get(item.authSessionId) : null;
    if (typeof mem === 'string' && mem.length > 0) return { ok: true, password: mem };
    const loaded = await rememberedStore.load();
    if (!loaded.ok) {
      if (loaded.code === 'CONFIG_UNAVAILABLE') {
        return {
          ok: false,
          code: 'CONFIG_UNAVAILABLE',
          message: loaded.message || '无法访问本地记住密码存储（CONFIG_UNAVAILABLE），已停用密码读取'
        };
      }
      return { ok: false, code: loaded.code || 'REAUTH_REQUIRED', message: loaded.message };
    }
    if (loaded.data?.hasPassword && typeof loaded.data.password === 'string') {
      return { ok: true, password: loaded.data.password };
    }
    return {
      ok: false,
      code: 'REAUTH_REQUIRED',
      message: '未检测到内存密码，请在「批量授权」重新输入密码后再继续'
    };
  }

  function verifyPageIdentity(page, execCtx, { requireLoadedCandidate = false } = {}) {
    const knownCandidates = state.pages
      .filter(p => numericId(p.profileId) && numericId(p.pageInternalId))
      .map(p => ({
        accountId: execCtx.accountId,
        bmId: execCtx.bmId,
        assetType: 'page',
        profileId: p.profileId,
        pageInternalId: p.pageInternalId
      }));
    const hasRelevantCandidate = knownCandidates.some(
      c => c.pageInternalId === page?.pageInternalId || (page?.profileId && c.profileId === page.profileId)
    );
    const useCandidates = requireLoadedCandidate || hasRelevantCandidate;
    return assertFiveWayAssetIdentity({
      expected: {
        accountId: execCtx.accountId,
        bmId: execCtx.bmId,
        assetType: 'page',
        profileId: page?.profileId,
        pageInternalId: page?.pageInternalId
      },
      observed: {
        accountId: execCtx.accountId,
        bmId: execCtx.bmId,
        assetType: 'page',
        profileId: page?.profileId,
        pageInternalId: page?.pageInternalId
      },
      ...(useCandidates ? { candidates: knownCandidates } : {}),
      operation: 'pageBulkAuth',
      channel: execCtx.mode === 'fixture' ? 'fixture' : 'browser-session',
      mode: execCtx.mode === 'fixture' ? 'fixture' : 'live'
    });
  }

  function ensureAuthQueue() {
    if (authQueueEntry) return authQueueEntry;
    const scope = resolvePersonalScope();
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }

    const itemStageByKey = new Map();
    const stageListeners = new Set();
    const emitStageUpdate = () => {
      for (const listener of [...stageListeners]) {
        try {
          listener();
        } catch {
          // Keep stage notifications resilient against UI listener errors.
        }
      }
      notify();
    };
    const setPageAuthStage = (item, completed, stageLabel) => {
      if (!item?.itemKey) return;
      const stage = { completed, total: 3, stageLabel };
      itemStageByKey.set(item.itemKey, stage);
      state.authStepProgress = { itemKey: item.itemKey, ...stage };
      emitStageUpdate();
    };
    const clearPageAuthStage = itemKey => {
      if (!itemKey || !itemStageByKey.has(itemKey)) return;
      itemStageByKey.delete(itemKey);
      if (state.authStepProgress?.itemKey === itemKey) {
        state.authStepProgress = null;
      }
      emitStageUpdate();
    };

    const inFlightBeforeSubmitBatches = new Set();

    const cleanupEphemeralPasswords = batchesList => {
      const activeAuthSessionIds = new Set();
      for (const batch of batchesList ?? []) {
        if (batch.status === 'finished' || batch.status === 'abandoned') continue;
        const hasInFlightSubmit =
          Array.isArray(batch.items) && batch.items.some(row => row.status === 'in-flight');
        const isBeforeSubmitActive = Boolean(batch.id && inFlightBeforeSubmitBatches.has(batch.id));
        const hasPendingWork =
          (batch.status === 'running' ||
            (batch.status === 'paused' && !batch.platformPaused && !lockedChallengeBatchIds.has(batch.id))) &&
          Array.isArray(batch.items) &&
          batch.items.some(row => row.status === 'queued' || row.status === 'in-flight');
        const hasPausedRetryableChallenge =
          batch.status === 'paused' &&
          !lockedChallengeBatchIds.has(batch.id) &&
          ((Array.isArray(batch.items) &&
            batch.items.some(row => row.status === 'unknown' && row.retryableChallenge === true)) ||
            activeChallengeBatchIds.has(batch.id) ||
            Boolean(opsQueue?.getActiveChallenge?.(batch.id)));
        if (hasInFlightSubmit || isBeforeSubmitActive || hasPendingWork || hasPausedRetryableChallenge) {
          for (const row of batch.items ?? []) {
            if (row.authSessionId) activeAuthSessionIds.add(row.authSessionId);
          }
        }
      }
      for (const sessionKey of [...ephemeralPasswords.keys()]) {
        if (!activeAuthSessionIds.has(sessionKey)) {
          ephemeralPasswords.delete(sessionKey);
        }
      }
    };

    const registerPageChallenge = ({ batchId, item, execCtx, challenge, stage }) => {
      if (!batchId || !challenge?.challengeId) return;
      const pageKey = `${item.profileId}:${item.pageInternalId}`;
      activeChallengeBatchIds.add(batchId);
      if (stage === 'submit') {
        pendingVerifiedPageKeyByBatch.set(batchId, pageKey);
      }
      const challengeInfo = {
        ...challenge,
        batchId,
        itemKey: item.itemKey,
        stage,
        nativeUrl: PAGE_PROFILE_ACCESS_SETTINGS_URL,
        adapter: scope.adapter,
        context: execCtx,
        onVerified: () => {
          if (stage === 'submit' && pendingVerifiedPageKeyByBatch.get(batchId) === pageKey) {
            authRuntime.activeReauthedPageKey = pageKey;
          }
          pendingVerifiedPageKeyByBatch.delete(batchId);
          activeChallengeBatchIds.delete(batchId);
          opsQueue?.clearActiveChallenge?.(batchId);
          if (stage === 'submit') {
            queue.requeueChallengeItemAndResume(batchId, item.itemKey);
          } else {
            queue.resume(batchId);
          }
        },
        onLockedOrFallback: fallbackReason => {
          pendingVerifiedPageKeyByBatch.delete(batchId);
          activeChallengeBatchIds.delete(batchId);
          lockedChallengeBatchIds.add(batchId);
          opsQueue?.markChallengeFallback?.(batchId, {
            reason: typeof fallbackReason === 'string' && fallbackReason ? fallbackReason : PAGE_SECURITY_CHALLENGE_MSG,
            nativeUrl: PAGE_PROFILE_ACCESS_SETTINGS_URL
          });
          opsQueue?.clearActiveChallenge?.(batchId);
          cleanupEphemeralPasswords(queue.snapshot()?.batches);
        }
      };
      opsQueue?.setActiveChallenge?.(batchId, challengeInfo);
      queueMicrotask(() => {
        if (sessionSignal?.aborted) return;
        if (opsQueue && opsQueue.getActiveChallenge?.(batchId)?.challengeId !== challenge.challengeId) return;
        openVerificationDrawer?.(challengeInfo);
      });
    };

    const queue = openBatchQueue({
      context: scope.context,
      kind: 'page_auth',
      storage,
      area: storageArea,
      locks,
      clock,
      random,
      sessionSignal,
      delayRange: PAGE_AUTH_DELAY_RANGE,
      maxItems: PAGE_AUTH_MAX_ITEMS,
      platformStops: scope.adapter.platformStops,
      beforeSubmit: async (item, execCtx, meta) => {
        if (meta?.batchId) inFlightBeforeSubmitBatches.add(meta.batchId);
        try {
        const activeCheck = checkActiveIdentityAndPlatform(scope, execCtx);
        if (!activeCheck.ok) {
          authRuntime.activeReauthedPageKey = null;
          clearPageAuthStage(item.itemKey);
          return activeCheck;
        }
        const gate = requiredContracts(scope.adapter, [
          'switchPageProfile',
          'reauthPagePassword',
          'invitePagePersonalAdmin'
        ]);
        if (!gate.ok) {
          clearPageAuthStage(item.itemKey);
          return gate;
        }

        const passRes = await resolveBatchPassword(item);
        if (!passRes.ok) {
          authRuntime.activeReauthedPageKey = null;
          clearPageAuthStage(item.itemKey);
          return {
            ok: false,
            code: passRes.code || 'REAUTH_REQUIRED',
            message: passRes.message || '未检测到内存密码，请在「批量授权」重新输入密码后再继续'
          };
        }
        const password = passRes.password;

        const idCheck = verifyPageIdentity(item, execCtx);
        if (!idCheck.ok) {
          authRuntime.activeReauthedPageKey = null;
          clearPageAuthStage(item.itemKey);
          return {
            ok: false,
            code: idCheck.code || 'READ_FAILED',
            message: idCheck.message || '主页双轨 ID 五项互证未通过，已阻断授权'
          };
        }

        const pageKey = `${item.profileId}:${item.pageInternalId}`;
        if (authRuntime.activeReauthedPageKey !== pageKey) {
          setPageAuthStage(item, 1, '正在切换主页身份…');
          const switchRes = await scope.adapter.execute(
            'switchPageProfile',
            {
              profileId: item.profileId,
              pageInternalId: item.pageInternalId
            },
            execCtx,
            { signal: sessionSignal }
          );
          if (!switchRes.ok) {
            authRuntime.activeReauthedPageKey = null;
            clearPageAuthStage(item.itemKey);
            if (GLOBAL_STOP_CODES.has(switchRes.code)) {
              const hasChallenge = switchRes.code === 'SECURITY_CHALLENGE' && Boolean(switchRes.challenge?.challengeId);
              const stopMsg = switchRes.code === 'SECURITY_CHALLENGE'
                ? (hasChallenge ? PAGE_SECURITY_CHALLENGE_IN_DRAWER_MSG : PAGE_SECURITY_CHALLENGE_MSG)
                : (switchRes.message || '切换主页身份触发平台暂停');
              recordAuditForItem(item, {
                status: 'paused',
                statusLabel: '安全熔断暂停',
                reason: stopMsg,
                sensitiveSecrets: [password]
              });
              if (hasChallenge) {
                registerPageChallenge({
                  batchId: meta?.batchId,
                  item,
                  execCtx,
                  challenge: switchRes.challenge,
                  stage: 'beforeSubmit'
                });
              }
              queue.pauseForPlatform(stopMsg, switchRes.retryAt);
              return { ok: false, code: switchRes.code, message: stopMsg };
            }
            return {
              ok: true,
              submitContext: {
                preflightItemError: {
                  reason: switchRes.message || '切换公共主页身份失败'
                },
                sensitiveSecrets: [password]
              }
            };
          }
          if (switchRes.data?.switched !== true) {
            authRuntime.activeReauthedPageKey = null;
            clearPageAuthStage(item.itemKey);
            return {
              ok: false,
              code: 'RESULT_UNKNOWN',
              message: '切换公共主页身份回执不明确，结果待核验'
            };
          }
          authRuntime.switchedToPageProfile = true;

          setPageAuthStage(item, 2, '正在本地重验密码…');
          const reauthRes = await scope.adapter.execute(
            'reauthPagePassword',
            {
              password,
              profileId: item.profileId,
              pageInternalId: item.pageInternalId
            },
            execCtx,
            { signal: sessionSignal }
          );
          if (!reauthRes.ok) {
            authRuntime.activeReauthedPageKey = null;
            clearPageAuthStage(item.itemKey);
            if (reauthRes.code === 'SECURITY_CHALLENGE') {
              const hasChallenge = Boolean(reauthRes.challenge?.challengeId);
              const challengeMsg = hasChallenge ? PAGE_SECURITY_CHALLENGE_IN_DRAWER_MSG : PAGE_SECURITY_CHALLENGE_MSG;
              recordAuditForItem(item, {
                status: 'paused',
                statusLabel: '安全熔断暂停',
                reason: challengeMsg,
                sensitiveSecrets: [password]
              });
              if (hasChallenge) {
                registerPageChallenge({
                  batchId: meta?.batchId,
                  item,
                  execCtx,
                  challenge: reauthRes.challenge,
                  stage: 'beforeSubmit'
                });
              }
              queue.pauseForPlatform(challengeMsg, reauthRes.retryAt);
              return { ok: false, code: 'SECURITY_CHALLENGE', message: challengeMsg };
            }
            if (GLOBAL_STOP_CODES.has(reauthRes.code)) {
              recordAuditForItem(item, {
                status: 'paused',
                statusLabel: '平台暂停',
                reason: reauthRes.message || '密码重验触发平台暂停',
                sensitiveSecrets: [password]
              });
              queue.pauseForPlatform(reauthRes.message, reauthRes.retryAt);
              return { ok: false, code: reauthRes.code, message: reauthRes.message };
            }
            if (reauthRes.code === 'REAUTH_FAILED') {
              if (item.authSessionId) ephemeralPasswords.delete(item.authSessionId);
              const errMsg = reauthRes.message || '登录密码校验未通过，请确认密码后重试';
              recordAuditForItem(item, {
                status: 'failed',
                statusLabel: '密码重验失败',
                reason: errMsg,
                sensitiveSecrets: [password]
              });
              return { ok: false, code: 'REAUTH_FAILED', message: errMsg };
            }
            return {
              ok: false,
              code: reauthRes.code || 'RESULT_UNKNOWN',
              message: reauthRes.message || '密码重验未完成，已暂停等待核验'
            };
          }

          const reauthConfirmed =
            reauthRes.data?.reauthIsSuccessful === true || reauthRes.data?.reauth_is_successful === true;
          if (!reauthConfirmed) {
            authRuntime.activeReauthedPageKey = null;
            clearPageAuthStage(item.itemKey);
            return {
              ok: false,
              code: 'RESULT_UNKNOWN',
              message: '密码重验回执未明确成功，已暂停等待核验'
            };
          }

          authRuntime.activeReauthedPageKey = pageKey;
        }

        return { ok: true, submitContext: { sensitiveSecrets: [password] } };
        } finally {
          if (meta?.batchId) inFlightBeforeSubmitBatches.delete(meta.batchId);
        }
      },
      submit: async (item, execCtx, submitContext, meta) => {
        const sensitiveSecrets = submitContext?.sensitiveSecrets ?? [];
        if (submitContext?.preflightItemError) {
          clearPageAuthStage(item.itemKey);
          recordAuditForItem(item, {
            status: 'failed',
            statusLabel: '失败',
            reason: submitContext.preflightItemError.reason,
            sensitiveSecrets
          });
          return { kind: 'item-error', reason: submitContext.preflightItemError.reason };
        }

        const idCheck = verifyPageIdentity(item, execCtx);
        if (!idCheck.ok) {
          authRuntime.activeReauthedPageKey = null;
          clearPageAuthStage(item.itemKey);
          const idReason = idCheck.message || '主页双轨 ID 五项互证未通过，已阻断授权';
          recordAuditForItem(item, {
            status: 'failed',
            statusLabel: '失败',
            reason: idReason,
            sensitiveSecrets
          });
          return { kind: 'item-error', reason: idReason };
        }

        setPageAuthStage(item, 3, '正在提交主页授权…');
        const res = await scope.adapter.execute(
          'invitePagePersonalAdmin',
          {
            profileId: item.profileId,
            pageInternalId: item.pageInternalId,
            targetUserId: item.targetUserId,
            permissions: [...PAGE_AUTH_DEFAULT_PERMISSIONS]
          },
          execCtx,
          { signal: sessionSignal }
        );
        clearPageAuthStage(item.itemKey);

        if (!res.ok) {
          if (res.code === 'SECURITY_CHALLENGE') {
            authRuntime.activeReauthedPageKey = null;
            const hasChallenge = Boolean(res.challenge?.challengeId);
            const challengeMsg = hasChallenge ? PAGE_SECURITY_CHALLENGE_IN_DRAWER_MSG : PAGE_SECURITY_CHALLENGE_MSG;
            recordAuditForItem(item, {
              status: 'paused',
              statusLabel: '安全熔断暂停',
              reason: challengeMsg,
              sensitiveSecrets
            });
            if (hasChallenge) {
              registerPageChallenge({
                batchId: meta?.batchId,
                item,
                execCtx,
                challenge: res.challenge,
                stage: 'submit'
              });
              return {
                kind: 'global-error',
                reason: challengeMsg,
                retryAt: res.retryAt,
                retryableChallenge: res.challenge.serverConfirmedNotApplied === true
              };
            }
            if (meta?.batchId) {
              pendingVerifiedPageKeyByBatch.delete(meta.batchId);
              activeChallengeBatchIds.delete(meta.batchId);
            }
            return { kind: 'global-error', reason: challengeMsg, retryAt: res.retryAt };
          }
          if (GLOBAL_STOP_CODES.has(res.code)) {
            authRuntime.activeReauthedPageKey = null;
            if (meta?.batchId) {
              pendingVerifiedPageKeyByBatch.delete(meta.batchId);
              activeChallengeBatchIds.delete(meta.batchId);
            }
          }
          const classified = classifyFailure(res);
          recordAuditForItem(item, {
            status: classified.kind === 'item-error' ? 'failed' : 'unknown',
            statusLabel: classified.kind === 'item-error' ? '失败' : '结果待核验',
            reason: classified.reason,
            sensitiveSecrets
          });
          return classified;
        }

        const data = res.data ?? {};
        const hasRawFlag = Object.hasOwn(data, 'is_invite_sent');
        const inviteSent = hasRawFlag ? data.is_invite_sent : data.isInviteSent;

        if (inviteSent === true) {
          const successReason = `已邀请，待接受（${PAGE_AUTH_DEFAULT_PERMISSION_LABEL}）`;
          recordAuditForItem(item, {
            status: 'invited',
            statusLabel: '已邀请，待接受',
            reason: successReason,
            sensitiveSecrets
          });
          return { kind: 'success', reason: successReason };
        }

        if (inviteSent === false) {
          const failReason = '平台拒绝了本次主页管理员授权邀请';
          recordAuditForItem(item, {
            status: 'failed',
            statusLabel: '失败',
            reason: failReason,
            sensitiveSecrets
          });
          return { kind: 'item-error', reason: failReason };
        }

        const unknownReason = '主页授权回执未明确 is_invite_sent === true，结果待核验';
        recordAuditForItem(item, {
          status: 'unknown',
          statusLabel: '结果待核验',
          reason: unknownReason,
          sensitiveSecrets
        });
        return { kind: 'unknown', reason: unknownReason };
      },
      check: async (item, execCtx, _submitContext, meta) => {
        const rosterRes = await scope.adapter.execute(
          'readPageAdminPermissions',
          {
            profileId: item.profileId || undefined,
            pageInternalId: item.pageInternalId
          },
          execCtx,
          { signal: sessionSignal }
        );
        if (!rosterRes.ok) {
          if (rosterRes.code === 'SECURITY_CHALLENGE') {
            const hasChallenge = Boolean(meta?.batchId && rosterRes.challenge?.challengeId);
            const challengeMsg = hasChallenge ? PAGE_SECURITY_CHALLENGE_IN_DRAWER_MSG : PAGE_SECURITY_CHALLENGE_MSG;
            if (hasChallenge) {
              registerPageChallenge({
                batchId: meta?.batchId,
                item,
                execCtx,
                challenge: rosterRes.challenge,
                stage: 'check'
              });
            }
            return {
              kind: 'global-error',
              pauseCode: 'SECURITY_CHALLENGE',
              reason: challengeMsg,
              retryAt: rosterRes.retryAt,
              checked: true
            };
          }
          return { ...classifyFailure(rosterRes), checked: true };
        }
        const data = rosterRes.data ?? {};
        const admins = Array.isArray(data.admins) ? data.admins : [];
        const pendingInvites = Array.isArray(data.pendingInvites) ? data.pendingInvites : [];
        const matchedAdmin = admins.some(
          row => row?.userId === item.targetUserId || row?.adminOrInviteeId === item.targetUserId || row?.id === item.targetUserId
        );
        if (matchedAdmin) {
          return { kind: 'success', reason: `已确认成为管理员（${PAGE_AUTH_DEFAULT_PERMISSION_LABEL}）`, checked: true };
        }
        const matchedInvite = pendingInvites.some(inv => inv?.inviteeId === item.targetUserId);
        if (matchedInvite) {
          return { kind: 'success', reason: `已邀请，待接受（${PAGE_AUTH_DEFAULT_PERMISSION_LABEL}）`, checked: true };
        }
        if (data.complete !== true) {
          return { kind: 'unknown', reason: '管理员名册分页未完整，结果待核验', checked: true };
        }
        return { kind: 'unknown', reason: '暂未在主页管理员或待处理邀请中查到记录，结果待核验', checked: true };
      }
    });

    authRuntime.authQueue = queue;
    const prevBatchStatus = new Map();
    const securityPausedBatches = new Set();

    if (!authRuntime.subscribedQueues.has(queue)) {
      authRuntime.subscribedQueues.add(queue);
      queue.subscribe(() => {
        const snap = queue.snapshot();
        let shouldRestorePersonal = false;
        let hasRunningBatch = false;
        for (const batch of snap.batches ?? []) {
          const prev = prevBatchStatus.get(batch.id);
          if (prev === 'running' && batch.status !== 'running') {
            authRuntime.activeReauthedPageKey = null;
          }
          if (batch.status === 'running') {
            hasRunningBatch = true;
            securityPausedBatches.delete(batch.id);
            lockedChallengeBatchIds.delete(batch.id);
            activeChallengeBatchIds.delete(batch.id);
            pendingVerifiedPageKeyByBatch.delete(batch.id);
          } else if (batch.status === 'paused') {
            if (isBatchSecurityChallengePaused(batch)) {
              securityPausedBatches.add(batch.id);
            } else {
              activeChallengeBatchIds.delete(batch.id);
              pendingVerifiedPageKeyByBatch.delete(batch.id);
            }
          } else if (batch.status === 'finished' || batch.status === 'abandoned') {
            if (prev !== undefined && prev !== 'finished' && prev !== 'abandoned') {
              if (!securityPausedBatches.has(batch.id)) {
                shouldRestorePersonal = true;
              }
              securityPausedBatches.delete(batch.id);
            }
            lockedChallengeBatchIds.delete(batch.id);
            activeChallengeBatchIds.delete(batch.id);
            pendingVerifiedPageKeyByBatch.delete(batch.id);
            opsQueue?.clearActiveChallenge?.(batch.id);
          }
          prevBatchStatus.set(batch.id, batch.status);
        }
        cleanupEphemeralPasswords(snap.batches);
        if (
          shouldRestorePersonal &&
          (authRuntime.switchedToPageProfile || authRuntime.switchedForRoster) &&
          !hasRunningBatch &&
          !sessionSignal?.aborted
        ) {
          authRuntime.switchedToPageProfile = false;
          authRuntime.switchedForRoster = false;
          void restorePersonalProfileBestEffort();
        }
      });
    }

    const observedQueue = {
      ready: queue.ready,
      pendingReason: (...args) => queue.pendingReason(...args),
      pendingReasonByKey: (...args) => queue.pendingReasonByKey(...args),
      subscribe(listener) {
        const unsubQueue = queue.subscribe(listener);
        stageListeners.add(listener);
        return () => {
          unsubQueue();
          stageListeners.delete(listener);
        };
      },
      snapshot() {
        const snap = queue.snapshot();
        if (!snap || !Array.isArray(snap.batches) || itemStageByKey.size === 0) return snap;
        return {
          ...snap,
          batches: snap.batches.map(batch => {
            if (batch.status !== 'running' || !Array.isArray(batch.items)) return batch;
            return {
              ...batch,
              items: batch.items.map(row => {
                if (row.status !== 'queued' && row.status !== 'in-flight') return row;
                const stage = itemStageByKey.get(row.itemKey);
                if (!stage) return row;
                return {
                  ...row,
                  reason: stage.stageLabel,
                  stageProgress: { ...stage }
                };
              })
            };
          })
        };
      },
      start: (...args) => queue.start(...args),
      pause: (...args) => queue.pause(...args),
      resume: (...args) => queue.resume(...args),
      requeueChallengeItemAndResume: (...args) => queue.requeueChallengeItemAndResume(...args),
      markRetriggerSubmitted: (...args) => queue.markRetriggerSubmitted(...args),
      markRetriggerResolved: (...args) => queue.markRetriggerResolved(...args),
      abandon: (...args) => queue.abandon(...args),
      check: (...args) => queue.check(...args),
      refresh: (...args) => queue.refresh(...args),
      pauseForPlatform: (...args) => queue.pauseForPlatform(...args),
      close: (...args) => queue.close(...args)
    };

    opsQueue?.registerQueue({
      context: scope.context,
      kind: 'page_auth',
      queue: observedQueue,
      bmLabel: '个人主页作用域',
      onRetriggerChallenge: createChallengeRetriggerHandler({
        scope,
        queue: observedQueue,
        opsQueue,
        openVerificationDrawer,
        sessionSignal,
        nativeUrl: PAGE_PROFILE_ACCESS_SETTINGS_URL,
        runCheck: async (item, execCtx) => {
          const rosterRes = await scope.adapter.execute(
            'readPageAdminPermissions',
            { profileId: item.profileId || undefined, pageInternalId: item.pageInternalId },
            execCtx,
            { signal: sessionSignal }
          );
          if (!rosterRes.ok) return rosterRes;
          const data = rosterRes.data ?? {};
          const admins = Array.isArray(data.admins) ? data.admins : [];
          const pendingInvites = Array.isArray(data.pendingInvites) ? data.pendingInvites : [];
          const matched =
            admins.some(row => row?.userId === item.targetUserId || row?.adminOrInviteeId === item.targetUserId || row?.id === item.targetUserId) ||
            pendingInvites.some(inv => inv?.inviteeId === item.targetUserId);
          if (matched) return { kind: 'success' };
          return data.complete === true ? { kind: 'unknown', confirmedNotApplied: true } : { kind: 'unknown', confirmedNotApplied: false };
        },
        runRetriggerSubmit: async (item, execCtx, { allowSecurityChallengeRetrigger }) => {
          const idCheck = verifyPageIdentity(item, execCtx);
          if (!idCheck.ok) return idCheck;
          const passRes = await resolveBatchPassword(item);
          if (!passRes.ok) {
            return {
              ok: false,
              code: passRes.code || 'REAUTH_REQUIRED',
              message: passRes.message || '未检测到内存密码，请在「批量授权」重新输入密码后再继续'
            };
          }
          const pageKey = `${item.profileId}:${item.pageInternalId}`;
          if (authRuntime.activeReauthedPageKey !== pageKey) {
            const switchRes = await scope.adapter.execute(
              'switchPageProfile',
              { profileId: item.profileId, pageInternalId: item.pageInternalId },
              execCtx,
              { signal: sessionSignal, allowSecurityChallengeRetrigger }
            );
            if (!switchRes.ok) return switchRes;
            authRuntime.switchedToPageProfile = true;
            const reauthRes = await scope.adapter.execute(
              'reauthPagePassword',
              { password: passRes.password, profileId: item.profileId, pageInternalId: item.pageInternalId },
              execCtx,
              { signal: sessionSignal, allowSecurityChallengeRetrigger }
            );
            if (!reauthRes.ok) return reauthRes;
            authRuntime.activeReauthedPageKey = pageKey;
          }
          return scope.adapter.execute(
            'invitePagePersonalAdmin',
            {
              profileId: item.profileId,
              pageInternalId: item.pageInternalId,
              targetUserId: item.targetUserId,
              permissions: [...PAGE_AUTH_DEFAULT_PERMISSIONS]
            },
            execCtx,
            { signal: sessionSignal, allowSecurityChallengeRetrigger, clearSecurityChallengeOnSuccess: true }
          );
        }
      })
    });

    authQueueEntry = { queue, context: scope.context, adapter: scope.adapter };
    return authQueueEntry;
  }

  async function enrichPageAdsEligibility({ generation, personalScope, bmIds, pageIdsByBm, signal }) {
    try {
      const payload = { bmIds, priority: 'low' };
      if (pageIdsByBm && Object.keys(pageIdsByBm).length > 0) {
        payload.pageIdsByBm = pageIdsByBm;
      }
      const res = await personalScope.adapter.execute(
        'readPageAdsEligibility',
        payload,
        personalScope.context,
        { signal }
      );
      if (!res?.ok || generation !== updateGeneration || signal?.aborted || sessionSignal?.aborted) {
        return;
      }
      const byPageId = res.data?.byPageId ?? {};
      const maybeYield = createBudgetYielder();
      let changed = false;
      const nextPages = [];
      for (let i = 0; i < state.pages.length; i += 1) {
        if (i > 0 && i % 128 === 0) {
          await maybeYield(signal);
          if (generation !== updateGeneration || signal?.aborted || sessionSignal?.aborted) return;
        }
        const page = state.pages[i];
        const restriction = byPageId[page.pageInternalId];
        if (!restriction) {
          nextPages.push(page);
          continue;
        }
        const merged = mergePageAdsEligibility(page, restriction);
        if (merged !== page) changed = true;
        nextPages.push(merged);
      }
      if (changed) {
        state.pages = nextPages;
        notify();
      }
    } catch {
      // Non-blocking enrichment: preserve first-screen list on transient failures.
    }
  }

  async function updatePages({ scope = 'all', pageIds = '', bmIds = '', signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }

    const input = {};
    if (scope === 'pageIds') {
      const parsed = parseNumericIdList(pageIds);
      if (parsed.invalid.length) {
        return {
          ok: false,
          code: 'INVALID_INPUT',
          message: `主页 ID 须为纯数字，发现无效输入：${parsed.invalid.join('、')}`
        };
      }
      if (!parsed.ids.length) {
        return { ok: false, code: 'INVALID_INPUT', message: '请输入至少 1 个主页 ID' };
      }
      input.pageIds = parsed.ids;
    } else if (scope === 'bmIds') {
      const parsed = parseNumericIdList(bmIds);
      if (parsed.invalid.length) {
        return {
          ok: false,
          code: 'INVALID_INPUT',
          message: `BM ID 须为纯数字，发现无效输入：${parsed.invalid.join('、')}`
        };
      }
      if (!parsed.ids.length) {
        return { ok: false, code: 'INVALID_INPUT', message: '请输入至少 1 个 BM ID' };
      }
      input.bmIds = parsed.ids;
    }

    const personalScope = resolvePersonalScope();
    if (!personalScope.ok) return personalScope;

    state.loading = true;
    state.progress = { completed: 0, total: null, stageLabel: '正在完整拉取当前账号关联公共主页…' };
    state.statusMessage = state.progress.stageLabel;
    notify();

    try {
      const res = await personalScope.adapter.execute(
        'listPages',
        input,
        personalScope.context,
        {
          signal,
          onProgress: info => {
            if (signal?.aborted || sessionSignal?.aborted) return;
            const completed = Number.isSafeInteger(info?.completed) ? info.completed : 1;
            const itemCount = Number.isSafeInteger(info?.itemCount) ? info.itemCount : 0;
            const stageLabel = `正在拉取公共主页（已读取第 ${completed} 页，累计 ${itemCount} 颗主页）…`;
            state.progress = { completed, total: info?.total ?? null, stageLabel };
            state.statusMessage = stageLabel;
            notify();
          }
        }
      );
      if (signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '查询已取消' };
      }
      if (!res.ok) {
        state.statusMessage = res.message || '读取公共主页列表失败';
        state.progress = { completed: state.progress?.completed ?? 0, total: null, stageLabel: state.statusMessage };
        return res;
      }

      const complete = res.data?.complete === true && res.data?.page_info?.has_next_page !== true;
      const rawItems = Array.isArray(res.data?.items) ? res.data.items : [];
      const items = [];
      const seenIds = new Set();
      const maybeYield = createBudgetYielder();
      for (let i = 0; i < rawItems.length; i += 1) {
        if (i > 0 && i % 128 === 0) {
          await maybeYield(signal);
          if (signal?.aborted || sessionSignal?.aborted) {
            return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '查询已取消' };
          }
        }
        const normalized = normalizePageRow(rawItems[i]);
        if (!normalized || seenIds.has(normalized.pageInternalId)) continue;
        seenIds.add(normalized.pageInternalId);
        items.push(normalized);
      }

      state.loaded = true;
      state.lastScope = { scope, pageIds, bmIds };
      state.pages = items;
      updateGeneration += 1;
      const currentGeneration = updateGeneration;
      const validIds = new Set(items.map(p => p.pageInternalId));
      for (const id of [...state.selectedIds]) {
        if (!validIds.has(id)) state.selectedIds.delete(id);
      }

      const pageCountInfo = Number.isSafeInteger(res.data?.pageCount) ? `（共 ${res.data.pageCount} 页）` : '';
      state.statusMessage = complete
        ? `已拉取 ${items.length} 颗公共主页${pageCountInfo}`
        : `已拉取 ${items.length} 颗公共主页（分页完整性未知）`;
      const finalPages = Number.isSafeInteger(res.data?.pageCount)
        ? res.data.pageCount
        : (state.progress?.completed || 1);
      state.progress = {
        completed: finalPages,
        total: finalPages,
        stageLabel: state.statusMessage
      };

      reportLoadedCounts?.({ pages: items.length });

      if (items.length > 0 && personalScope.adapter.availability?.('readPageAdsEligibility')?.ok) {
        const pageIdsByBm = {};
        for (const page of items) {
          if (!numericId(page.ownerBmId) || !numericId(page.pageInternalId)) continue;
          if (!pageIdsByBm[page.ownerBmId]) pageIdsByBm[page.ownerBmId] = [];
          if (!pageIdsByBm[page.ownerBmId].includes(page.pageInternalId)) {
            pageIdsByBm[page.ownerBmId].push(page.pageInternalId);
          }
        }
        const bmIdsForElig = Object.keys(pageIdsByBm);
        void enrichPageAdsEligibility({
          generation: currentGeneration,
          personalScope,
          bmIds: bmIdsForElig,
          pageIdsByBm,
          signal
        });
      }

      return {
        ok: true,
        pages: items,
        complete,
        pageCount: res.data?.pageCount ?? null,
        message: state.statusMessage,
        progress: { ...state.progress }
      };
    } finally {
      state.loading = false;
      notify();
    }
  }

  function setSearchText(value) {
    state.searchText = String(value ?? '');
    notify();
  }

  function selectPage(pageInternalId, checked = true) {
    if (!state.pages.some(page => page.pageInternalId === pageInternalId)) return false;
    if (checked) state.selectedIds.add(pageInternalId);
    else state.selectedIds.delete(pageInternalId);
    notify();
    return true;
  }

  function selectAllVisible(checked = true) {
    for (const row of getFilteredPages()) {
      if (checked) state.selectedIds.add(row.pageInternalId);
      else state.selectedIds.delete(row.pageInternalId);
    }
    notify();
  }

  function getFilteredPages() {
    const query = state.searchText.trim().toLowerCase();
    if (!query) return state.pages;
    return state.pages.filter(row =>
      [row.name, row.pageInternalId, row.profileId, row.ownerBmId, row.ownerBmName]
        .some(field => String(field ?? '').toLowerCase().includes(query))
    );
  }

  function getSelectedPages() {
    return state.pages.filter(row => state.selectedIds.has(row.pageInternalId));
  }

  async function loadRememberedPassword() {
    return rememberedStore.load();
  }

  async function saveRememberedPassword(password) {
    return rememberedStore.save(password);
  }

  async function clearRememberedPassword() {
    ephemeralPasswords.clear();
    return rememberedStore.clear();
  }

  async function reviewPageBulkAuth({
    pageIds,
    targetsText,
    password,
    rememberPassword = false,
    signal
  } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }

    const selectedPages = Array.isArray(pageIds) && pageIds.length
      ? pageIds.map(id => state.pages.find(p => p.pageInternalId === id) || { pageInternalId: id, profileId: null, name: '' })
      : getSelectedPages();

    if (!selectedPages.length) {
      return { ok: false, code: 'EMPTY_SELECTION', message: '请先在主页表格中勾选至少 1 颗公共主页' };
    }

    const parsedTargets = parsePageAuthTargets(targetsText);
    if (!parsedTargets.ok) return parsedTargets;
    if (!parsedTargets.targets.length) {
      return {
        ok: false,
        code: 'INVALID_INPUT',
        invalid: parsedTargets.invalid,
        message: parsedTargets.invalid.length
          ? `受权人格式无效：${parsedTargets.invalid.join('、')}`
          : '请输入至少 1 个受权人 UID 或 Facebook 个人主页链接'
      };
    }

    const totalRawTasks = selectedPages.length * parsedTargets.targets.length;
    if (totalRawTasks > PAGE_AUTH_MAX_ITEMS) {
      return {
        ok: false,
        code: 'MAX_ITEMS_EXCEEDED',
        maxItems: PAGE_AUTH_MAX_ITEMS,
        totalTasks: totalRawTasks,
        message: `所选主页（${selectedPages.length}）× 受权人（${parsedTargets.targets.length}）= ${totalRawTasks} 项，超过单批上限 ${PAGE_AUTH_MAX_ITEMS} 项，请减少主页或受权人数量。`
      };
    }

    if (typeof password !== 'string' || password.length === 0) {
      return { ok: false, code: 'INVALID_INPUT', message: '请输入当前 Facebook 登录密码用于本地加密重验' };
    }

    const personalScope = resolvePersonalScope();
    if (!personalScope.ok) return personalScope;

    for (const page of selectedPages) {
      const idCheck = verifyPageIdentity(page, personalScope.context, {
        requireLoadedCandidate: state.loaded && state.pages.length > 0
      });
      if (!idCheck.ok) {
        return {
          ok: false,
          code: idCheck.code || 'READ_FAILED',
          message: idCheck.message || '所选主页缺少有效的双轨 ID（Profile ID 与内部 ID）五项互证，已阻断批量授权'
        };
      }
    }

    const gate = requiredContracts(personalScope.adapter, [
      'resolvePageTargetUser',
      'switchPageProfile',
      'reauthPagePassword',
      'invitePagePersonalAdmin'
    ]);

    const resolveAvail = personalScope.adapter.availability('resolvePageTargetUser');
    const resolvedTargets = [];
    const seenResolvedIds = new Set();

    for (const target of parsedTargets.targets) {
      if (signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '核对已取消' };
      }

      let targetUserId = target.uid;
      let targetName = '';

      if (resolveAvail.ok) {
        const res = await personalScope.adapter.execute(
          'resolvePageTargetUser',
          {
            target: target.lookupTarget,
            uid: target.uid,
            url: target.raw,
            profileId: selectedPages[0]?.profileId || undefined
          },
          personalScope.context,
          { signal }
        );
        if (!res.ok) {
          return {
            ok: false,
            code: res.code || 'INVALID_INPUT',
            message: `受权人解析失败（${target.display}）：${res.message || '无法识别目标用户'}`
          };
        }
        if (!numericId(res.data?.userId)) {
          return {
            ok: false,
            code: 'READ_FAILED',
            message: `受权人解析失败（${target.display}）：未返回有效数字 UID`
          };
        }
        targetUserId = res.data.userId;
        targetName = typeof res.data?.name === 'string' ? res.data.name.trim() : '';
      } else if (!numericId(targetUserId)) {
        return {
          ok: false,
          code: resolveAvail.code || 'CONTRACT_UNCONFIGURED',
          message: `用户名链接解析契约未就绪，请改用纯数字 UID：${resolveAvail.message || ''}`
        };
      }

      if (seenResolvedIds.has(targetUserId)) continue;
      seenResolvedIds.add(targetUserId);
      resolvedTargets.push(
        Object.freeze({
          ...target,
          userId: targetUserId,
          name: targetName,
          summary: targetName ? `${targetName} (${targetUserId})` : `UID ${targetUserId}`
        })
      );
    }

    const { queue } = ensureAuthQueue();
    await queue.ready;

    // Order by page first so each page performs switchPageProfile -> reauthPagePassword once before its targets.
    const rows = [];
    for (const page of selectedPages) {
      const pageLabel = page.name ? `${page.name} (${page.pageInternalId})` : page.pageInternalId;
      for (const target of resolvedTargets) {
        const itemKey = `page_auth:${page.pageInternalId}:${target.userId}`;
        const overlapReason = queue.pendingReasonByKey(itemKey);
        const status = overlapReason ? 'skipped' : 'queued';
        rows.push(
          Object.freeze({
            itemKey,
            title: `${pageLabel} → ${target.summary}`,
            pageInternalId: page.pageInternalId,
            profileId: page.profileId || null,
            pageName: page.name || '',
            targetUserId: target.userId,
            targetDisplay: target.display,
            targetSummary: target.summary,
            permissionLabel: PAGE_AUTH_DEFAULT_PERMISSION_LABEL,
            status,
            reason: overlapReason || `待提交（${PAGE_AUTH_DEFAULT_PERMISSION_LABEL}）`
          })
        );
      }
    }

    if (rows.length > PAGE_AUTH_MAX_ITEMS) {
      return {
        ok: false,
        code: 'MAX_ITEMS_EXCEEDED',
        maxItems: PAGE_AUTH_MAX_ITEMS,
        message: `总任务数 ${rows.length} 项超过单批上限 ${PAGE_AUTH_MAX_ITEMS} 项，请分批提交。`
      };
    }

    const sendCount = rows.filter(row => row.status === 'queued').length;
    const skipCount = rows.length - sendCount;
    const canConfirm = Boolean(gate.ok && sendCount > 0);

    const plan = Object.freeze({
      ok: true,
      permissionLabel: PAGE_AUTH_DEFAULT_PERMISSION_LABEL,
      selectedPages: Object.freeze(selectedPages.map(p => ({
        pageInternalId: p.pageInternalId,
        profileId: p.profileId || null,
        name: p.name || ''
      }))),
      resolvedTargets: Object.freeze(resolvedTargets),
      invalidTargets: parsedTargets.invalid,
      duplicateCount: parsedTargets.duplicateCount,
      rows: Object.freeze(rows),
      sendCount,
      skipCount,
      totalCount: rows.length,
      canConfirm,
      rememberPassword: Boolean(rememberPassword),
      gateOk: gate.ok,
      gateMessage: gate.ok ? '' : gate.message,
      message: !gate.ok
        ? `主页批量授权契约未就绪：${gate.message}`
        : sendCount > 0
          ? `已核对 ${rows.length} 项授权任务（待提交 ${sendCount} 项，跳过 ${skipCount} 项 · 默认「${PAGE_AUTH_DEFAULT_PERMISSION_LABEL}」）`
          : '所选授权任务均已在队列或结果待核验中，暂无可提交项'
    });

    planSecrets.set(plan, { password, rememberPassword: Boolean(rememberPassword) });
    return plan;
  }

  async function confirmPageBulkAuth(plan, overrides = {}) {
    if (!plan?.ok || !plan.canConfirm || !Array.isArray(plan.rows) || !plan.rows.length) {
      throw new Error('当前没有可提交的主页批量授权任务，请重新核对');
    }
    if (plan.rows.length > PAGE_AUTH_MAX_ITEMS) {
      const err = new Error(`单批最多仅支持 ${PAGE_AUTH_MAX_ITEMS} 项，请分批提交`);
      err.code = 'MAX_ITEMS_EXCEEDED';
      throw err;
    }

    const secretEntry = planSecrets.get(plan);
    planSecrets.delete(plan);
    const password = typeof overrides.password === 'string' && overrides.password.length > 0
      ? overrides.password
      : secretEntry?.password;
    const rememberPassword = overrides.rememberPassword !== undefined
      ? Boolean(overrides.rememberPassword)
      : Boolean(secretEntry?.rememberPassword);

    if (typeof password !== 'string' || password.length === 0) {
      throw new Error('缺少有效的登录密码，请重新输入后再提交');
    }

    const scope = resolvePersonalScope();
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }

    for (const row of plan.rows) {
      if (row.status === 'skipped') continue;
      const idCheck = verifyPageIdentity(row, scope.context);
      if (!idCheck.ok) {
        const err = new Error(idCheck.message || '主页双轨 ID 五项互证未通过，已阻断提交');
        err.code = idCheck.code || 'READ_FAILED';
        throw err;
      }
    }

    let remembered = false;
    if (rememberPassword) {
      const saveRes = await rememberedStore.save(password);
      if (!saveRes.ok) {
        const err = new Error(saveRes.message || '保存已记住密码失败');
        err.code = saveRes.code;
        throw err;
      }
      remembered = true;
    }

    const authSessionId = globalThis.crypto?.randomUUID?.() || `auth-${clock.now()}-${Math.random()}`;
    ephemeralPasswords.set(authSessionId, password);

    const { queue } = ensureAuthQueue();
    await queue.ready;

    // Sanitized items only: never include plaintext password or ciphertext envelope.
    const sanitizedItems = plan.rows.map(row => ({
      itemKey: row.itemKey,
      title: row.title,
      pageInternalId: row.pageInternalId,
      profileId: row.profileId || null,
      pageName: row.pageName || '',
      targetUserId: row.targetUserId,
      targetDisplay: row.targetDisplay,
      targetSummary: row.targetSummary,
      permissionLabel: PAGE_AUTH_DEFAULT_PERMISSION_LABEL,
      authSessionId,
      status: row.status,
      reason: row.reason
    }));

    try {
      const batchId = queue.start(sanitizedItems);
      return {
        batchId,
        sendCount: plan.sendCount,
        remembered
      };
    } catch (error) {
      ephemeralPasswords.delete(authSessionId);
      throw error;
    }
  }

  function listAuditLogs(filter) {
    return auditStore.list(filter);
  }

  function clearAuditLogs() {
    const cleared = auditStore.clear();
    notify();
    return cleared;
  }

  function resolveKnownPage(target) {
    if (target && typeof target === 'object') {
      const internal = numericId(target.pageInternalId) ? target.pageInternalId : null;
      const profile = numericId(target.profileId) ? target.profileId : null;
      const known =
        (internal && state.pages.find(p => p.pageInternalId === internal)) ||
        (profile && state.pages.find(p => p.profileId === profile)) ||
        null;
      return {
        pageInternalId: internal ?? known?.pageInternalId ?? null,
        profileId: profile ?? known?.profileId ?? null,
        pageName: cleanRosterString(target.pageName ?? target.name ?? known?.name ?? '')
      };
    }
    const id = typeof target === 'string' ? target.trim() : '';
    if (!numericId(id)) return null;
    const known = state.pages.find(p => p.pageInternalId === id || (p.profileId && p.profileId === id)) || null;
    if (known) {
      return {
        pageInternalId: known.pageInternalId,
        profileId: known.profileId ?? null,
        pageName: known.name || ''
      };
    }
    return {
      pageInternalId: id,
      profileId: null,
      pageName: ''
    };
  }

  async function loadPageAdminRoster(pageId, { signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }

    const resolved = resolveKnownPage(pageId);
    if (!resolved || (!resolved.pageInternalId && !resolved.profileId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '请选择有效的主页后再读取管理员列表' };
    }

    const scope = resolvePersonalScope();
    if (!scope.ok) return scope;

    const gate = requiredContracts(scope.adapter, ['readPageAdminPermissions']);
    if (!gate.ok) return gate;

    const combinedSignal = signal && sessionSignal ? AbortSignal.any([signal, sessionSignal]) : (signal ?? sessionSignal);
    const reqInput = {
      ...(resolved.pageInternalId ? { pageInternalId: resolved.pageInternalId } : {}),
      ...(resolved.profileId ? { profileId: resolved.profileId } : {})
    };

    let res = await scope.adapter.execute('readPageAdminPermissions', reqInput, scope.context, {
      signal: combinedSignal
    });
    if (signal?.aborted || sessionSignal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '读取管理员列表已取消' };
    }
    if (
      session &&
      (!session.context ||
        session.context.accountId !== scope.context.accountId ||
        session.context.mode !== scope.context.mode)
    ) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '当前登录 FB 账号已切换，请重新核验后读取管理员列表' };
    }
    if (!res.ok) {
      const canAutoSwitchForRoster =
        scope.context.mode === 'live' &&
        res.code === 'READ_FAILED' &&
        (!res.diagnostic?.stage || ['invalid-response', 'dual-id-missing', 'scope-mismatch'].includes(res.diagnostic.stage)) &&
        numericId(resolved.profileId) &&
        scope.adapter.availability?.('switchPageProfile')?.ok &&
        !hasRunningAuthBatch();
      if (!canAutoSwitchForRoster) return res;

      authRuntime.activeReauthedPageKey = null;
      pendingVerifiedPageKeyByBatch.clear();
      const switchRes = await scope.adapter.execute(
        'switchPageProfile',
        {
          profileId: resolved.profileId,
          ...(resolved.pageInternalId ? { pageInternalId: resolved.pageInternalId } : {})
        },
        scope.context,
        { signal: combinedSignal }
      );
      if (signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '读取管理员列表已取消' };
      }
      if (
        session &&
        (!session.context ||
          session.context.accountId !== scope.context.accountId ||
          session.context.mode !== scope.context.mode)
      ) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '当前登录 FB 账号已切换，请重新核验后读取管理员列表' };
      }
      if (!switchRes.ok) return switchRes;
      if (switchRes.data?.switched !== true) {
        return { ok: false, code: 'RESULT_UNKNOWN', message: '切换公共主页身份回执不明确，结果待核验' };
      }
      authRuntime.activeReauthedPageKey = null;
      authRuntime.switchedForRoster = true;

      res = await scope.adapter.execute('readPageAdminPermissions', reqInput, scope.context, {
        signal: combinedSignal
      });
      if (signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '读取管理员列表已取消' };
      }
      if (
        session &&
        (!session.context ||
          session.context.accountId !== scope.context.accountId ||
          session.context.mode !== scope.context.mode)
      ) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '当前登录 FB 账号已切换，请重新核验后读取管理员列表' };
      }
      if (!res.ok) return res;
    }

    const data = res.data ?? {};
    const respProfileId = numericId(data.profileId)
      ? data.profileId
      : (numericId(data.profile_business_id) ? data.profile_business_id : null);
    const respInternalId = numericId(data.pageInternalId)
      ? data.pageInternalId
      : (numericId(data.delegatePageId)
        ? data.delegatePageId
        : (numericId(data.delegate_page?.pageID) ? data.delegate_page.pageID : null));

    if (!respProfileId || !respInternalId) {
      return {
        ok: false,
        code: 'READ_FAILED',
        message: '读取主页管理员名册失败 · 响应缺少双轨 ID（Profile ID 或内部主页 ID），已保守阻断展示'
      };
    }

    if (resolved.profileId && respProfileId && resolved.profileId !== respProfileId) {
      return {
        ok: false,
        code: 'READ_FAILED',
        message: `主页公开 ID 不匹配（期望 ${resolved.profileId}，实际 ${respProfileId}），已阻断展示`
      };
    }
    if (resolved.pageInternalId && respInternalId && resolved.pageInternalId !== respInternalId) {
      return {
        ok: false,
        code: 'READ_FAILED',
        message: `主页内部 ID 不匹配（期望 ${resolved.pageInternalId}，实际 ${respInternalId}），已阻断展示`
      };
    }

    const profileId = respProfileId ?? resolved.profileId ?? null;
    const pageInternalId = respInternalId ?? resolved.pageInternalId ?? null;
    const pageName = cleanRosterString(data.pageName) || resolved.pageName || '';

    const rawAdmins = Array.isArray(data.admins) ? data.admins : [];
    const adminMap = new Map();
    for (const rawAdmin of rawAdmins) {
      const normalized = normalizeRosterAdmin(rawAdmin);
      if (!normalized) continue;
      const dedupKey = normalized.adminOrInviteeId || normalized.userId || normalized.id;
      if (!adminMap.has(dedupKey)) adminMap.set(dedupKey, normalized);
    }
    const admins = Object.freeze([...adminMap.values()]);

    const rawInvites = Array.isArray(data.pendingInvites) ? data.pendingInvites : [];
    const pendingInvites = Object.freeze(rawInvites.map(normalizeRosterPendingInvite).filter(Boolean));

    const rawPartners = Array.isArray(data.partnerBms) ? data.partnerBms : [];
    const partnerBms = Object.freeze(rawPartners.map(normalizeRosterBusiness).filter(Boolean));

    const owningBusiness = normalizeRosterBusiness(data.owningBusiness);

    const pageInfos = data.pageInfos && typeof data.pageInfos === 'object' ? data.pageInfos : null;
    const pageInfosComplete = pageInfos
      ? Object.values(pageInfos).every(info => info && info.has_next_page === false)
      : true;
    const complete = data.complete === true && pageInfosComplete;
    const warning = complete
      ? null
      : '分页未完整：当前管理员名册可能未返回全部记录，结果仅供参考，请勿当作全量名册或据此判定“查无此人”。';

    const roster = Object.freeze({
      pageInternalId,
      delegatePageId: pageInternalId,
      profileId,
      profile_business_id: profileId,
      pageName,
      viewerRoleCategory: cleanRosterString(data.viewerRoleCategory) || null,
      admins,
      pendingInvites,
      partnerBms,
      owningBusiness,
      pendingAgencyRequestCount: Number.isSafeInteger(data.pendingAgencyRequestCount) ? data.pendingAgencyRequestCount : 0,
      pendingAdminChange: data.pendingAdminChange ?? null,
      pageInfos,
      complete,
      warning,
      loadedAt: clock.now()
    });

    return {
      ok: true,
      ...roster,
      roster
    };
  }

  async function cancelPendingPageInvite({
    pageInternalId,
    profileId,
    pageName = '',
    invite,
    signal,
    refresh = true
  } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    if (!invite || typeof invite !== 'object') {
      return { ok: false, code: 'INVITE_NOT_CANCELLABLE', message: '缺少待处理授权记录，无法执行撤销' };
    }
    if (invite.cancellable === false) {
      return { ok: false, code: 'INVITE_NOT_CANCELLABLE', message: '当前待处理授权不支持撤销' };
    }

    // Never infer inviteId from inviteeId or admin_or_invitee_id.
    const inviteId =
      cleanRosterString(invite.inviteId) ||
      cleanRosterString(invite.profile_admin_invite_id) ||
      cleanRosterString(invite.id);
    if (!inviteId) {
      return {
        ok: false,
        code: 'INVITE_NOT_CANCELLABLE',
        message: '缺少可用的取消邀请标识（profile_admin_invite_id / inviteId），禁止以受邀人 UID 替代撤销'
      };
    }

    const resolved = resolveKnownPage({ pageInternalId, profileId, pageName });
    if (!resolved || (!resolved.pageInternalId && !resolved.profileId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '缺少有效的主页编号，无法撤销待处理授权' };
    }

    const scope = resolvePersonalScope();
    if (!scope.ok) return scope;

    const activeCheck = checkActiveIdentityAndPlatform(scope, scope.context);
    if (!activeCheck.ok) return activeCheck;

    const gate = requiredContracts(scope.adapter, ['cancelPageAdminInvite']);
    if (!gate.ok) return gate;

    if (scope.context.mode === 'live' || (resolved.profileId && resolved.pageInternalId)) {
      const idCheck = verifyPageIdentity(resolved, scope.context, {
        requireLoadedCandidate: state.loaded && state.pages.length > 0
      });
      if (!idCheck.ok) {
        return {
          ok: false,
          code: idCheck.code || 'READ_FAILED',
          message: idCheck.message || '主页双轨 ID 五项互证未通过，已阻断撤销待处理授权'
        };
      }
    }

    const combinedSignal = signal && sessionSignal ? AbortSignal.any([signal, sessionSignal]) : (signal ?? sessionSignal);
    if (
      scope.context.mode === 'live' &&
      numericId(resolved.profileId) &&
      scope.adapter.availability('switchPageProfile').ok
    ) {
      authRuntime.activeReauthedPageKey = null;
      pendingVerifiedPageKeyByBatch.clear();
      const switchRes = await scope.adapter.execute(
        'switchPageProfile',
        {
          profileId: resolved.profileId,
          ...(resolved.pageInternalId ? { pageInternalId: resolved.pageInternalId } : {})
        },
        scope.context,
        { signal: combinedSignal }
      );
      if (signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '撤销操作已取消' };
      }
      if (
        session &&
        (!session.context ||
          session.context.accountId !== scope.context.accountId ||
          session.context.mode !== scope.context.mode)
      ) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '当前登录 FB 账号已切换，请重新核验' };
      }
      if (!switchRes.ok) {
        return switchRes;
      }
      if (switchRes.data?.switched !== true) {
        return { ok: false, code: 'RESULT_UNKNOWN', message: '切换公共主页身份回执不明确，结果待核验' };
      }
      authRuntime.switchedForRoster = true;
    }

    const res = await scope.adapter.execute(
      'cancelPageAdminInvite',
      {
        inviteId,
        ...(resolved.pageInternalId ? { pageInternalId: resolved.pageInternalId } : {}),
        ...(resolved.profileId ? { profileId: resolved.profileId } : {})
      },
      scope.context,
      { signal: combinedSignal }
    );

    if (signal?.aborted || sessionSignal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '撤销操作已取消' };
    }
    if (
      session &&
      (!session.context ||
        session.context.accountId !== scope.context.accountId ||
        session.context.mode !== scope.context.mode)
    ) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '当前登录 FB 账号已切换，结果待核验' };
    }

    const inviteeId = cleanRosterString(invite.inviteeId ?? invite.invitee_id ?? invite.admin_profile?.id) || '';
    const inviteeName = cleanRosterString(invite.inviteeName ?? invite.invitee_name ?? invite.admin_profile?.name) || '';
    const targetSummary = inviteeName && inviteeId
      ? `${inviteeName} (${inviteeId})`
      : (inviteeName || (inviteeId ? `UID ${inviteeId}` : `邀请 ${inviteId}`));
    const permissionLabel = Array.isArray(invite.permissions) && invite.permissions.length
      ? invite.permissions.join(', ')
      : '—';

    if (!res.ok) {
      const classified = classifyFailure(res);
      const status = classified.kind === 'global-error'
        ? 'paused'
        : (classified.kind === 'item-error' ? 'failed' : 'unknown');
      const statusLabel = status === 'paused' ? '安全熔断暂停' : (status === 'failed' ? '失败' : '结果待核验');
      auditStore.append({
        action: 'cancel_page_invite',
        actionLabel: PAGE_AUDIT_ACTION_LABELS.cancel_page_invite,
        pageInternalId: resolved.pageInternalId || '',
        profileId: resolved.profileId || '',
        pageName: resolved.pageName || '',
        targetSummary,
        permissionLabel,
        status,
        statusLabel,
        reason: classified.reason
      });
      notify();
      return res;
    }

    if (res.data?.cancelled !== true) {
      const unknownMsg = '撤销待处理授权回执不明确，结果待核验';
      auditStore.append({
        action: 'cancel_page_invite',
        actionLabel: PAGE_AUDIT_ACTION_LABELS.cancel_page_invite,
        pageInternalId: resolved.pageInternalId || '',
        profileId: resolved.profileId || '',
        pageName: resolved.pageName || '',
        targetSummary,
        permissionLabel,
        status: 'unknown',
        statusLabel: '结果待核验',
        reason: unknownMsg
      });
      notify();
      return { ok: false, code: 'RESULT_UNKNOWN', message: unknownMsg };
    }

    const auditEntry = auditStore.append({
      action: 'cancel_page_invite',
      actionLabel: PAGE_AUDIT_ACTION_LABELS.cancel_page_invite,
      pageInternalId: resolved.pageInternalId || '',
      profileId: resolved.profileId || '',
      pageName: resolved.pageName || '',
      targetSummary,
      permissionLabel,
      status: 'cancelled',
      statusLabel: PAGE_AUDIT_STATUS_LABELS.cancelled,
      reason: `已撤销待处理授权邀请（ID: ${inviteId}）`
    });
    notify();

    let refreshedRoster = null;
    let refreshWarning = null;
    if (refresh !== false) {
      const refreshed = await loadPageAdminRoster(resolved, { signal });
      if (refreshed.ok) {
        refreshedRoster = refreshed.roster;
      } else {
        refreshWarning = refreshed.message || '刷新管理员名册失败';
      }
    }

    return {
      ok: true,
      inviteId,
      cancelled: true,
      auditEntry,
      roster: refreshedRoster,
      refreshWarning,
      message: '已撤销待处理授权邀请'
    };
  }

  function reattachPersistedQueues() {
    const personalCtx = session?.contextForPersonal
      ? session.contextForPersonal()
      : derivePersonalContext(context);
    if (!opsQueue || !personalCtx?.mode || !numericId(personalCtx?.accountId) || sessionSignal?.aborted) {
      return;
    }

    const prefix = `pixel.batch.v1.${personalCtx.mode}.${personalCtx.accountId}.PERSONAL.page_auth.`;
    const attach = () => {
      if (sessionSignal?.aborted) return;
      try {
        ensureAuthQueue();
      } catch {
        // Ignore unconfigured scopes during passive queue reattachment.
      }
    };
    if (hasPersistedStorageBatch(storage, prefix)) {
      attach();
    } else {
      void hasPersistedAreaBatch(prefix, storageArea).then(found => {
        if (found) attach();
      });
    }
  }

  const auditScope = Object.freeze({
    mode: context?.mode ?? session?.context?.mode ?? null,
    accountId: context?.accountId ?? session?.context?.accountId ?? null,
    key: auditStore.key
  });

  function snapshot() {
    const filteredPages = getFilteredPages();
    const selectedPages = getSelectedPages();
    return {
      loaded: state.loaded,
      loading: state.loading,
      pages: state.pages,
      filteredPages,
      selectedPages,
      selectedIds: new Set(state.selectedIds),
      searchText: state.searchText,
      statusMessage: state.statusMessage,
      progress: state.progress ? { ...state.progress } : null,
      authStepProgress: state.authStepProgress ? { ...state.authStepProgress } : null,
      auditLogCount: auditStore.list().length,
      auditScope
    };
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  async function restorePersonalProfileAfterRoster() {
    if (authRuntime.switchedForRoster !== true || sessionSignal?.aborted) return false;
    if (hasRunningOrChallengePausedAuthBatch()) return false;
    authRuntime.switchedForRoster = false;
    authRuntime.activeReauthedPageKey = null;
    await restorePersonalProfileBestEffort();
    return true;
  }

  const adminRemovalController = createPageAdminRemovalController({
    getScope: () => resolvePersonalScope(),
    ensurePageProfileContext: async (scope, page, signal) => {
      if (scope.context.mode !== 'live' || !numericId(page.profileId) || !scope.adapter.availability('switchPageProfile').ok) {
        return { ok: true };
      }
      const res = await scope.adapter.execute(
        'switchPageProfile',
        { profileId: page.profileId, ...(page.pageInternalId ? { pageInternalId: page.pageInternalId } : {}) },
        scope.context,
        { signal }
      );
      if (!res.ok) return res;
      if (res.data?.switched !== true) {
        return { ok: false, code: 'RESULT_UNKNOWN', message: '切换公共主页身份回执不明确，结果待核验' };
      }
      authRuntime.switchedForRoster = true;
      return { ok: true };
    },
    reauthWithPassword: async (scope, { profileId, password }, signal) => {
      if (scope.context.mode !== 'live' && !password) return { ok: true };
      const reauthRes = await scope.adapter.execute(
        'reauthPagePassword',
        { password, profileId },
        scope.context,
        { signal }
      );
      if (!reauthRes.ok) return reauthRes;
      const reauthConfirmed =
        reauthRes.data?.reauthIsSuccessful === true ||
        reauthRes.data?.reauth_is_successful === true ||
        reauthRes.data?.reauthSuccess === true;
      if (!reauthConfirmed) {
        return { ok: false, code: 'RESULT_UNKNOWN', message: '密码重验回执不明确，结果待核验' };
      }
      return { ok: true };
    },
    appendSanitizedAudit: ({ action, pageInternalId, profileId, targetLabel, status, reason }) => {
      auditStore.append({
        action,
        pageInternalId,
        profileId,
        targetSummary: targetLabel,
        status,
        reason
      });
    },
    invalidateRosterCache: () => {},
    openVerificationDrawer,
    sessionSignal
  });

  reattachPersistedQueues();

  return {
    snapshot,
    subscribe,
    updatePages,
    setSearchText,
    selectPage,
    selectAllVisible,
    getFilteredPages,
    getSelectedPages,
    loadRememberedPassword,
    saveRememberedPassword,
    clearRememberedPassword,
    reviewPageBulkAuth,
    confirmPageBulkAuth,
    loadPageAdminRoster,
    cancelPendingPageInvite,
    removePagePersonalAdmin: adminRemovalController.removePersonalAdmin,
    removePagePartnerBm: adminRemovalController.removePartnerBm,
    restorePersonalProfileAfterRoster,
    listAuditLogs,
    clearAuditLogs,
    auditScope,
    reattachPersistedQueues
  };
}
