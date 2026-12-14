import { openBatchQueue } from '../batch-queue.mjs';
import { requiredContracts } from '../contract-adapter.mjs';
import { deriveAccountContext, deriveBmContext } from '../session.mjs';
import { createBmAddAdAccountController } from './bm-add-ad-account.mjs';
import { parseNumericIdList } from './id-list.mjs';
import { createChallengeRetriggerHandler, handleQueueSecurityChallenge } from './two-step-queue-helper.mjs';

export { parseNumericIdList };

const numericId = value => typeof value === 'string' && /^\d+$/.test(value);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PENDING_INVITE_STATUSES = new Set(['PENDING', 'PENDING_INTEGRITY_REVIEW']);
const isPendingInviteStatus = status => PENDING_INVITE_STATUSES.has(String(status ?? '').trim().toUpperCase());
const isIntegrityReviewStatus = status => String(status ?? '').trim().toUpperCase() === 'PENDING_INTEGRITY_REVIEW';

const GLOBAL_STOP_CODES = new Set([
  'AUTH_MISSING',
  'AUTH_EXPIRED',
  'IDENTITY_UNVERIFIED',
  'LOGIN_REQUIRED',
  'RATE_LIMITED',
  'SECURITY_CHALLENGE'
]);

export const BM_CONNECT_MAX_ITEMS = 100;
export const BM_INVITE_MAX_ITEMS = 15;
export const BM_REMOVE_MEMBER_MAX_ITEMS = 15;
export const BM_REMOVE_AD_ACCOUNT_MAX_ITEMS = 50;
export const BM_ADD_PAGE_MAX_ITEMS = 15;
export const BM_ADD_PAGE_MODES = Object.freeze(['claim', 'request']);
export const BM_ADD_PAGE_MODE_LABELS = Object.freeze({
  claim: '获取归属权',
  request: '申请访问权限'
});
export const BM_ADD_PAGE_PERMISSION_PRESETS = Object.freeze([
  Object.freeze({
    id: 'auto_full',
    label: '自动匹配可用权限',
    description: '现代主页自动申请全部控制权限，经典主页自动匹配广告与成效分析权限',
    keys: Object.freeze(['FULL_CONTROL']),
    defaultSelected: true,
    supportedVariants: Object.freeze(['PROFILE_PLUS_DELEGATE_PAGE', 'LEGACY_PAGE'])
  })
]);
export const BM_INVITE_ROLES = Object.freeze(['EMPLOYEE', 'ADMIN']);
export const BM_INVITE_ROLE_LABELS = Object.freeze({
  EMPLOYEE: '基本权限（普通成员）',
  ADMIN: '完全控制（管理员）'
});
export const INVITE_PASSTHROUGH_KEYS = Object.freeze([
  'chosen_account_type',
  'invite_join_id',
  'biz_login_source',
  'join_id'
]);

const BM_CONNECT_SESSION_TOKEN_KEY_PREFIX = 'bm.connect.session-tokens.v1.';
const bmConnectTokenMemory = new Map();
const bmConnectSessionOps = new Map();
const connectPlanTokens = new WeakMap();

const connectTokenStorageKey = accountId => `${BM_CONNECT_SESSION_TOKEN_KEY_PREFIX}${accountId}`;

function enqueueConnectSessionOp(storageKey, task) {
  const prev = bmConnectSessionOps.get(storageKey) ?? Promise.resolve();
  const next = prev.then(task, task);
  bmConnectSessionOps.set(storageKey, next);
  return next;
}

function hashTokenFingerprint(token) {
  let h1 = 0x811c9dc5n;
  let h2 = 0xcbf29ce484222325n;
  for (let i = 0; i < token.length; i += 1) {
    const code = BigInt(token.charCodeAt(i));
    h1 = ((h1 ^ code) * 0x01000193n) & 0xffffffffn;
    h2 = ((h2 ^ code) * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  const combined = ((h1 << 32n) ^ h2) & 0xffffffffffffn;
  return combined.toString(16).padStart(12, '0');
}

function classifyFailure(response) {
  let kind = 'unknown';
  if (GLOBAL_STOP_CODES.has(response?.code)) kind = 'global-error';
  else if (response?.code === 'RESULT_UNKNOWN') kind = 'unknown';
  else if (
    response?.code === 'INVITE_INVALID' ||
    response?.code === 'IDENTITY_MISMATCH' ||
    response?.code === 'ITEM_FAILED' ||
    response?.code === 'INVALID_INPUT' ||
    response?.code === 'SELF_REMOVAL_BLOCKED' ||
    response?.code === 'OWNED_ASSET_PROTECTED'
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
 * Strictly validate BM invitation links:
 * - Only https://business.facebook.com/invitation/
 * - Unique non-empty token query param
 * - Deduplicates by token and preserves 4 passthrough parameters verbatim
 * - Enforces <= 100 items and never exposes raw tokens in title/itemKey/invalid reasons
 */
export function parseBmInvitationLinks(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const items = [];
  const invalid = [];
  const seenTokens = new Map();
  let duplicateCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNumber = i + 1;
    const rawLine = lines[i].trim();
    if (!rawLine) continue;

    let parsed;
    try {
      parsed = new URL(rawLine);
    } catch {
      invalid.push({ lineNumber, reason: `第 ${lineNumber} 行不是有效的 HTTPS 邀请链接` });
      continue;
    }

    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname !== 'business.facebook.com' ||
      parsed.port !== '' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/invitation/'
    ) {
      invalid.push({
        lineNumber,
        reason: `第 ${lineNumber} 行链接域名或路径不在白名单内（仅允许 https://business.facebook.com/invitation/）`
      });
      continue;
    }

    const tokens = parsed.searchParams.getAll('token');
    if (tokens.length !== 1) {
      invalid.push({
        lineNumber,
        reason: `第 ${lineNumber} 行必须包含且仅包含 1 个 token 参数`
      });
      continue;
    }

    const token = tokens[0].trim();
    if (!token || /\s/.test(token)) {
      invalid.push({
        lineNumber,
        reason: `第 ${lineNumber} 行 token 参数为空或格式无效`
      });
      continue;
    }

    if (seenTokens.has(token)) {
      duplicateCount += 1;
      continue;
    }

    const passthrough = {};
    for (const key of INVITE_PASSTHROUGH_KEYS) {
      const value = parsed.searchParams.get(key);
      if (typeof value === 'string' && value.trim()) {
        passthrough[key] = value.trim();
      }
    }

    const index = items.length + 1;
    const fingerprint = hashTokenFingerprint(token);
    const itemKey = `bm_connect:${fingerprint}`;
    const title = `邀请链接 #${index}（摘要 ${fingerprint}）`;

    seenTokens.set(token, true);
    items.push(
      Object.freeze({
        lineNumber,
        token,
        fingerprint,
        itemKey,
        title,
        passthrough: Object.freeze(passthrough)
      })
    );
  }

  if (items.length > BM_CONNECT_MAX_ITEMS) {
    return {
      ok: false,
      code: 'MAX_ITEMS_EXCEEDED',
      items: [],
      invalid,
      duplicateCount,
      maxItems: BM_CONNECT_MAX_ITEMS,
      message: `单次最多仅支持导入 ${BM_CONNECT_MAX_ITEMS} 条邀请链接（当前去重后 ${items.length} 条），请分批提交。`
    };
  }

  return {
    ok: true,
    items: Object.freeze(items),
    invalid: Object.freeze(invalid),
    duplicateCount,
    maxItems: BM_CONNECT_MAX_ITEMS,
    message: items.length
      ? `已解析 ${items.length} 条有效邀请链接${duplicateCount ? `（已按 token 去重 ${duplicateCount} 条）` : ''}${invalid.length ? `，另有 ${invalid.length} 行格式无效` : ''}`
      : '未解析到有效邀请链接'
  };
}

/** Parse and deduplicate invite emails (max 15 per batch). */
export function parseBmInviteEmails(text) {
  const tokens = String(text ?? '')
    .split(/[\s,，;；]+/)
    .map(item => item.trim())
    .filter(Boolean);

  const emails = [];
  const invalid = [];
  const seen = new Set();
  let duplicateCount = 0;

  for (const raw of tokens) {
    const normalized = raw.toLowerCase();
    if (!EMAIL_RE.test(normalized)) {
      if (!invalid.includes(raw)) invalid.push(raw);
      continue;
    }
    if (seen.has(normalized)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(normalized);
    emails.push(normalized);
  }

  if (emails.length > BM_INVITE_MAX_ITEMS) {
    return {
      ok: false,
      code: 'MAX_ITEMS_EXCEEDED',
      emails: [],
      invalid,
      duplicateCount,
      maxItems: BM_INVITE_MAX_ITEMS,
      message: `单批最多仅支持邀请 ${BM_INVITE_MAX_ITEMS} 个邮箱（当前去重后 ${emails.length} 个），请分批提交。`
    };
  }

  return {
    ok: true,
    emails: Object.freeze(emails),
    invalid: Object.freeze(invalid),
    duplicateCount,
    maxItems: BM_INVITE_MAX_ITEMS,
    message: emails.length
      ? `已解析 ${emails.length} 个有效邮箱${duplicateCount ? `（去重 ${duplicateCount} 个）` : ''}`
      : '请输入至少 1 个有效邮箱'
  };
}

/** Infer normalized BM role ('ADMIN' | 'EMPLOYEE' | null) from a roster row. */
export function inferBmMemberRole(row) {
  if (!row || typeof row !== 'object') return null;
  const direct = String(row.role ?? '').trim().toUpperCase();
  if (direct === 'ADMIN' || direct === 'EMPLOYEE') return direct;

  const summary = String(row.roleSummary ?? '').trim();
  if (summary.includes('完全访问') || /\bADMIN\b/i.test(summary) || /full control/i.test(summary)) {
    return 'ADMIN';
  }
  if (summary.includes('基本权限') || /\bEMPLOYEE\b/i.test(summary) || /partial|basic/i.test(summary)) {
    return 'EMPLOYEE';
  }

  const tasks = [
    ...new Set(
      (Array.isArray(row.permittedBusinessAccountTasks) ? row.permittedBusinessAccountTasks : [])
        .map(t => String(t ?? '').trim())
        .filter(Boolean)
    )
  ];
  if (tasks.includes('926381')) return 'ADMIN';
  if (tasks.includes('388517')) return 'EMPLOYEE';
  if (tasks.length === 1 && tasks[0] === '926381894526285') return 'EMPLOYEE';
  if (tasks.length > 1 && tasks.includes('926381894526285')) return 'ADMIN';
  if (tasks.includes('388517145453246')) return 'EMPLOYEE';
  return null;
}

/** Classify an email against a complete BM people/invites roster before sending. */
export function classifyBmInviteTarget(email, targetRole, rosterItems = []) {
  const normalizedEmail = String(email ?? '').trim().toLowerCase();
  const role = targetRole === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE';
  const roleLabel = BM_INVITE_ROLE_LABELS[role];

  const matches = (Array.isArray(rosterItems) ? rosterItems : []).filter(row => {
    const candidates = [row?.email, row?.invitedEmail, row?.pendingEmail, row?.actionsEmail]
      .filter(v => typeof v === 'string' && v.trim())
      .map(v => v.trim().toLowerCase());
    return candidates.includes(normalizedEmail);
  });

  if (!matches.length) {
    return { status: 'queued', state: 'ready', reason: `可邀请（${roleLabel}）` };
  }

  const pendingMatch = matches.find(
    row => row?.kind === 'invite' || isPendingInviteStatus(row?.roleRequestStatus)
  );
  if (pendingMatch) {
    if (isIntegrityReviewStatus(pendingMatch.roleRequestStatus)) {
      return { status: 'skipped', state: 'pending-integrity-review', reason: '已有待平台完整性审核邀请（须采取行动），已跳过' };
    }
    return { status: 'skipped', state: 'pending-invite', reason: '已有待处理邀请，已跳过' };
  }

  const memberMatch = matches.find(row => row?.kind === 'member') ?? matches[0];
  const existingRole = inferBmMemberRole(memberMatch);
  if (existingRole === null) {
    return { status: 'skipped', state: 'unverified-role', reason: '成员现有权限待核验，已保守跳过' };
  }
  if (existingRole === role) {
    return {
      status: 'skipped',
      state: 'same-role',
      reason: `已是同权限成员（${BM_INVITE_ROLE_LABELS[existingRole]}），已跳过`
    };
  }
  return {
    status: 'queued',
    state: 'upgrade-role',
    reason: `当前为 ${BM_INVITE_ROLE_LABELS[existingRole]}，可发送 ${roleLabel} 邀请`
  };
}

/** Enforce single-BM selection before entering Remove Auth drawer (Ticket 11). */
export function validateRemoveAuthSelection(selectedBusinesses) {
  const list = Array.isArray(selectedBusinesses) ? selectedBusinesses : [];
  if (list.length === 0) {
    return { ok: false, code: 'EMPTY_SELECTION', message: '请先在表格中勾选 1 个 BM' };
  }
  if (list.length > 1) {
    return {
      ok: false,
      code: 'MULTI_BM_SELECTION',
      message: '「删除授权」仅支持单个 BM，请取消多余勾选后重试'
    };
  }
  if (!numericId(list[0]?.id)) {
    return { ok: false, code: 'INVALID_INPUT', message: '选中的 BM 编号无效' };
  }
  return { ok: true, business: list[0] };
}

const BM_ADD_PAGE_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'business.facebook.com'
]);

/** Enforce single-BM selection before entering Add Asset drawer (Ticket 18). */
export function validateAddAssetSelection(selectedBusinesses) {
  const list = Array.isArray(selectedBusinesses) ? selectedBusinesses : [];
  if (list.length === 0) {
    return { ok: false, code: 'EMPTY_SELECTION', message: '请先在表格中勾选 1 个 BM' };
  }
  if (list.length > 1) {
    return {
      ok: false,
      code: 'MULTI_BM_SELECTION',
      message: '「增加资产」仅支持单个 BM，请取消多余勾选后重试'
    };
  }
  if (!numericId(list[0]?.id)) {
    return { ok: false, code: 'INVALID_INPUT', message: '选中的 BM 编号无效' };
  }
  return { ok: true, business: list[0] };
}

/**
 * Parse and strictly validate BM add-page targets:
 * - Pure numeric Profile ID (`^\d+$`)
 * - `https://(www.|m.|business.)?facebook.com/profile.php?id=<digits>`
 * - `https://(www.|m.|business.)?facebook.com/<digits>`
 * Enforces HTTPS domain whitelist, deduplication by profileId, and <= 15 limit.
 */
export function parseBmAddPageTargets(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const items = [];
  const invalid = [];
  const seenProfileIds = new Set();
  let duplicateCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNumber = i + 1;
    const rawLine = lines[i].trim();
    if (!rawLine) continue;

    const tokens = rawLine.split(/[\s,，;；]+/).filter(Boolean);
    for (const token of tokens) {
      let profileId = null;
      let sourceKind = 'id';
      let query = '';

      if (numericId(token)) {
        profileId = token;
        sourceKind = 'id';
        query = `https://www.facebook.com/profile.php?id=${token}`;
      } else {
        let parsed;
        try {
          parsed = new URL(token);
        } catch {
          invalid.push({ lineNumber, raw: token, reason: `第 ${lineNumber} 行输入既不是纯数字主页 ID，也不是有效的 HTTPS 主页链接` });
          continue;
        }

        const host = parsed.hostname.toLowerCase();
        if (
          parsed.protocol !== 'https:' ||
          !BM_ADD_PAGE_HOSTS.has(host) ||
          parsed.port !== '' ||
          parsed.username !== '' ||
          parsed.password !== ''
        ) {
          invalid.push({
            lineNumber,
            raw: token,
            reason: `第 ${lineNumber} 行链接协议或域名不在白名单内（仅允许 https://facebook.com 及其 www/m/business 子域）`
          });
          continue;
        }

        if (parsed.pathname === '/profile.php') {
          const ids = parsed.searchParams.getAll('id');
          if (ids.length !== 1 || !numericId(ids[0])) {
            invalid.push({
              lineNumber,
              raw: token,
              reason: `第 ${lineNumber} 行 profile.php 链接缺少唯一纯数字 id 参数`
            });
            continue;
          }
          profileId = ids[0];
          sourceKind = 'url';
          query = token;
        } else {
          const match = /^\/(\d+)\/?$/.exec(parsed.pathname);
          if (!match) {
            invalid.push({
              lineNumber,
              raw: token,
              reason: `第 ${lineNumber} 行主页链接路径缺少纯数字主页 ID（不支持无数字 ID 的短链）`
            });
            continue;
          }
          profileId = match[1];
          sourceKind = 'url';
          query = token;
        }
      }

      if (seenProfileIds.has(profileId)) {
        duplicateCount += 1;
        continue;
      }

      seenProfileIds.add(profileId);
      items.push(
        Object.freeze({
          lineNumber,
          profileId,
          rawId: sourceKind === 'id' ? token : null,
          rawInput: token,
          sourceKind,
          query
        })
      );
    }
  }

  if (items.length > BM_ADD_PAGE_MAX_ITEMS) {
    return {
      ok: false,
      code: 'MAX_ITEMS_EXCEEDED',
      items: [],
      invalid: Object.freeze(invalid),
      duplicateCount,
      maxItems: BM_ADD_PAGE_MAX_ITEMS,
      message: `单批最多仅支持处理 ${BM_ADD_PAGE_MAX_ITEMS} 个公共主页（当前去重后 ${items.length} 个），请分批提交。`
    };
  }

  return {
    ok: true,
    items: Object.freeze(items),
    invalid: Object.freeze(invalid),
    duplicateCount,
    maxItems: BM_ADD_PAGE_MAX_ITEMS,
    message: items.length
      ? `已解析 ${items.length} 个公共主页目标${duplicateCount ? `（去重 ${duplicateCount} 个）` : ''}${invalid.length ? `，另有 ${invalid.length} 项格式无效` : ''}`
      : '请输入至少 1 个公共主页 ID 或主页链接'
  };
}

const normalizeIdentityText = value => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const normalizeEmailText = value => String(value ?? '').trim().toLowerCase();

/**
 * Triple-check whether a BM people/invites row represents the current operator account:
 * 1) UID / id / businessUserID === context.accountId
 * 2) isSelf === true or exact normalized accountName match
 * 3) Exact email match when context provides an email
 */
export function isCurrentAccountMember(row, context) {
  if (!row || typeof row !== 'object') return false;

  const selfBusinessUserId = String(context?.selfBusinessUserId ?? '').trim();
  if (numericId(selfBusinessUserId)) {
    const bmUserCandidates = [
      row.businessUserID,
      row.businessUserId,
      row.id,
      row.memberRowId,
      ...(row.kind !== 'invite' ? [row.targetId] : [])
    ]
      .map(value => String(value ?? '').trim())
      .filter(Boolean);
    if (bmUserCandidates.includes(selfBusinessUserId)) return true;
  }

  const accountId = String(context?.accountId ?? '').trim();
  if (numericId(accountId)) {
    const idCandidates = [row.userId, row.uid, row.businessUserID, row.businessUserId, row.id]
      .map(value => String(value ?? '').trim())
      .filter(Boolean);
    if (idCandidates.includes(accountId)) return true;
  }

  if (row.isSelf === true) return true;

  const ctxNames = [context?.accountName, context?.name, context?.selfBusinessUserName]
    .map(normalizeIdentityText)
    .filter(Boolean);
  if (ctxNames.length > 0) {
    const nameCandidates = [row.name, row.businessUserName, row.fullName]
      .map(normalizeIdentityText)
      .filter(Boolean);
    if (ctxNames.some(ctxName => nameCandidates.includes(ctxName))) return true;
  }

  const ctxEmails = [context?.accountEmail, context?.email, context?.userEmail, context?.selfBusinessUserEmail]
    .map(normalizeEmailText)
    .filter(Boolean);
  if (ctxEmails.length > 0) {
    const rowEmails = [row.email, row.actionsEmail, row.invitedEmail, row.pendingEmail]
      .map(normalizeEmailText)
      .filter(Boolean);
    if (ctxEmails.some(email => rowEmails.includes(email))) return true;
  }

  return false;
}

/** Normalize and classify a BM member or pending invite row for safe removal. */
export function classifyBmRemovablePerson(row, context) {
  const kind =
    row?.kind === 'invite' ||
    row?.typename === 'BusinessRoleRequest' ||
    isPendingInviteStatus(row?.roleRequestStatus)
      ? 'invite'
      : 'member';

  const id = String(row?.id ?? '').trim();
  const businessUserID = String(row?.businessUserID ?? row?.businessUserId ?? '').trim();
  const userId = String(row?.userId ?? row?.uid ?? '').trim();
  const inviteId = kind === 'invite' ? (String(row?.inviteId ?? '').trim() || id) : '';
  const targetId = kind === 'invite' ? inviteId : (businessUserID || id || userId);
  const name = String(row?.name ?? row?.businessUserName ?? '').trim();
  const invitedEmail = String(row?.invitedEmail ?? '').trim();
  const pendingEmail = String(row?.pendingEmail ?? '').trim();
  const actionsEmail = String(row?.actionsEmail ?? '').trim();
  const email = String(row?.email || invitedEmail || pendingEmail || actionsEmail || '').trim();
  const role = inferBmMemberRole(row);
  const roleSummary = String(row?.roleSummary ?? '').trim() || (role ? BM_INVITE_ROLE_LABELS[role] : '');

  const isCurrentAccount = isCurrentAccountMember(row, context);
  const isLastMv4bKeyAdmin = row?.isLastMv4bKeyAdmin === true || row?.is_last_mv4b_key_admin === true;
  const pendingBusinessSars = Array.isArray(row?.pendingBusinessSars)
    ? row.pendingBusinessSars
    : (Array.isArray(row?.pending_business_sars) ? row.pending_business_sars : []);
  const hasAdminRemovalUnderIntegrityReview = Boolean(
    row?.hasAdminRemovalUnderIntegrityReview === true ||
    row?.has_admin_removal_under_integrity_review === true ||
    pendingBusinessSars.some(sar => String(sar?.action_type ?? '').trim() === 'BUSINESS_REMOVE_USER')
  );
  const canViewerRemoveResult =
    row?.canViewerRemoveResult !== undefined
      ? row.canViewerRemoveResult
      : (row?.can_viewer_remove_result ?? null);
  const canViewerRemoveBlocked =
    canViewerRemoveResult === false ||
    (Boolean(canViewerRemoveResult) && typeof canViewerRemoveResult === 'object' && canViewerRemoveResult.did_pass_policy === false);
  const isInvitationCancellable =
    row?.isInvitationCancellable !== undefined
      ? row.isInvitationCancellable
      : (row?.is_invitation_cancellable ?? null);

  let removable = true;
  let blockCode = null;
  let blockReason = '';

  if (isCurrentAccount) {
    removable = false;
    blockCode = 'SELF_REMOVAL_BLOCKED';
    blockReason = '当前账号受保护，禁止移除自身';
  } else if (isLastMv4bKeyAdmin) {
    removable = false;
    blockCode = 'LAST_KEY_ADMIN_PROTECTED';
    blockReason = '最后一位关键管理员，不可移除';
  } else if (kind === 'member' && hasAdminRemovalUnderIntegrityReview) {
    removable = false;
    blockCode = 'ADMIN_REMOVAL_UNDER_INTEGRITY_REVIEW';
    blockReason = '该成员已有待审批移除请求（审批移除中）';
  } else if (kind === 'member' && canViewerRemoveBlocked) {
    removable = false;
    blockCode = 'REMOVE_NOT_PERMITTED';
    blockReason = '当前权限不允许移除该成员';
  } else if (kind === 'invite' && (canViewerRemoveBlocked || isInvitationCancellable === false)) {
    removable = false;
    blockCode = 'INVITE_NOT_CANCELLABLE';
    blockReason = '该待处理邀请不可取消';
  } else if (!targetId) {
    removable = false;
    blockCode = 'INVALID_TARGET';
    blockReason = '缺少有效记录编号，不可操作';
  }

  return Object.freeze({
    selectionKey: `${kind}:${targetId || id}`,
    kind,
    id,
    memberRowId: kind === 'member' ? id : '',
    businessUserID,
    businessUserId: businessUserID,
    userId,
    inviteId,
    targetId,
    name,
    email,
    invitedEmail,
    pendingEmail,
    actionsEmail,
    role,
    roleRequestStatus: String(row?.roleRequestStatus ?? '').trim() || null,
    roleSummary,
    isSelf: isCurrentAccount,
    isCurrentAccount,
    isLastMv4bKeyAdmin,
    hasAdminRemovalUnderIntegrityReview,
    pendingBusinessSars: Object.freeze([...pendingBusinessSars]),
    canViewerRemoveResult,
    isInvitationCancellable,
    removable,
    blockCode,
    blockReason
  });
}

/** Filter BM people and pending invites by name, ID, or email. */
export function filterBmPeopleAndInvites(items, query) {
  const list = Array.isArray(items) ? items : [];
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return list;
  return list.filter(row =>
    [
      row?.name,
      row?.id,
      row?.businessUserID,
      row?.userId,
      row?.targetId,
      row?.email,
      row?.invitedEmail,
      row?.pendingEmail,
      row?.actionsEmail
    ].some(field => String(field ?? '').toLowerCase().includes(q))
  );
}

/** Normalize and classify a BM ad account row ('owned' is protected, 'client' is removable). */
export function classifyBmRemovableAdAccount(row) {
  const adAccountId = String(row?.adAccountId ?? row?.businessId ?? '').trim();
  const ownership = row?.ownership === 'owned' ? 'owned' : row?.ownership === 'client' ? 'client' : 'unknown';

  let removable = false;
  let blockCode = null;
  let blockReason = '';
  let ownershipLabel = '归属未知';

  if (!numericId(adAccountId)) {
    blockCode = 'INVALID_INPUT';
    blockReason = '广告账户编号无效';
    ownershipLabel = '编号无效';
  } else if (ownership === 'owned') {
    blockCode = 'OWNED_ASSET_PROTECTED';
    blockReason = '本 BM 自有资产 · 不可移出';
    ownershipLabel = '本 BM 自有资产 · 不可移出';
  } else if (ownership === 'client') {
    removable = true;
    ownershipLabel = '共享访问权限';
  } else {
    blockCode = 'OWNERSHIP_UNVERIFIED';
    blockReason = '资产归属状态未知，已保守禁选';
    ownershipLabel = '归属未知';
  }

  return Object.freeze({
    selectionKey: `ad:${adAccountId}`,
    adAccountId,
    businessId: adAccountId,
    name: String(row?.name ?? '').trim(),
    accountStatus: row?.accountStatus ?? null,
    disableReason: row?.disableReason ?? null,
    ownership,
    ownershipLabel,
    removable,
    blockCode,
    blockReason
  });
}

/** Filter BM ad accounts by name or ad account ID (including act_ prefix). */
export function filterBmAdAccounts(items, query) {
  const list = Array.isArray(items) ? items : [];
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return list;
  return list.filter(row =>
    [row?.name, row?.adAccountId, row?.businessId, row?.adAccountId ? `act_${row.adAccountId}` : '']
      .some(field => String(field ?? '').toLowerCase().includes(q))
  );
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

async function hasPersistedAreaBatch(prefix) {
  const area = globalThis.chrome?.storage?.local;
  if (!area || typeof area.get !== 'function') return false;
  const indexKey = `${prefix}ids`;
  try {
    const stored = (await area.get(indexKey))?.[indexKey];
    return Array.isArray(stored) && stored.length > 0;
  } catch {
    return false;
  }
}

/**
 * Create the V2 BM Management domain controller.
 * Starts blank with zero automatic network requests until updateBusinesses() is called.
 */
export function createBmWorkbench({
  session = null,
  adapter = null,
  adapterForAccount = null,
  adapterForBm = null,
  context,
  sessionSignal,
  storage = globalThis.localStorage,
  sessionStorageArea = globalThis.chrome?.storage?.session,
  locks = globalThis.window?.navigator?.locks,
  clock = undefined,
  random = Math.random,
  opsQueue = null,
  openVerificationDrawer = null,
  reportLoadedCounts = null,
  onChange = null
} = {}) {
  const listeners = new Set();
  if (typeof onChange === 'function') listeners.add(onChange);

  const selfBusinessUserByBmId = new Map();
  let selfBusinessUsersLoaded = false;
  sessionSignal?.addEventListener(
    'abort',
    () => {
      selfBusinessUserByBmId.clear();
      selfBusinessUsersLoaded = false;
    },
    { once: true }
  );

  function enrichContextWithSelf(baseContext, bmId) {
    const selfEntry = selfBusinessUserByBmId.get(bmId);
    if (!selfEntry) return baseContext;
    return {
      ...baseContext,
      selfBusinessUserId: selfEntry.businessUserId,
      ...(selfEntry.email ? { selfBusinessUserEmail: selfEntry.email } : {}),
      ...(selfEntry.name ? { selfBusinessUserName: selfEntry.name } : {})
    };
  }

  async function resolveSelfContext(scope, bmId, signal) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    if (selfBusinessUserByBmId.has(bmId) || selfBusinessUsersLoaded) {
      return { ok: true, context: enrichContextWithSelf(scope.context, bmId) };
    }
    if (!scope.adapter.availability?.('readSelfBusinessUsers')?.ok) {
      return { ok: true, context: scope.context };
    }
    try {
      const res = await scope.adapter.execute('readSelfBusinessUsers', {}, scope.context, { signal });
      if (sessionSignal?.aborted || signal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
      }
      if (!res?.ok) {
        if (GLOBAL_STOP_CODES.has(res?.code)) return res;
        return { ok: true, context: scope.context };
      }
      const byBmId = res.data?.byBmId;
      if (byBmId && typeof byBmId === 'object') {
        for (const [entryBmId, entry] of Object.entries(byBmId)) {
          const cleanBmId = String(entryBmId ?? '').trim();
          const businessUserId = String(entry?.businessUserId ?? '').trim();
          if (!numericId(cleanBmId) || !numericId(businessUserId)) continue;
          selfBusinessUserByBmId.set(cleanBmId, {
            businessUserId,
            email: typeof entry?.email === 'string' ? entry.email.trim() : '',
            name: typeof entry?.name === 'string' ? entry.name.trim() : ''
          });
        }
      }
      if (res.data?.complete === true) {
        selfBusinessUsersLoaded = true;
      }
      return { ok: true, context: enrichContextWithSelf(scope.context, bmId) };
    } catch {
      if (sessionSignal?.aborted || signal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
      }
      return { ok: true, context: scope.context };
    }
  }

  let connectQueueEntry = null;
  const inviteQueues = new Map();
  const removeMemberQueues = new Map();
  const removeAdAccountQueues = new Map();
  const addPageQueues = new Map();
  const businessIdByItemKey = new Map();
  const bmPagesNativeSettingsUrl = bmId => `https://business.facebook.com/latest/settings/pages?business_id=${bmId}`;

  function writeConnectTokens(accountId, entries) {
    if (!numericId(accountId) || !entries.length) return;
    const key = connectTokenStorageKey(accountId);
    const memMap = bmConnectTokenMemory.get(key) ?? new Map();
    for (const [itemKey, token] of entries) {
      if (typeof itemKey === 'string' && itemKey && typeof token === 'string' && token) {
        memMap.set(itemKey, token);
      }
    }
    bmConnectTokenMemory.set(key, memMap);
    if (typeof sessionStorageArea?.set === 'function') {
      const snapshotObj = Object.fromEntries(memMap);
      void enqueueConnectSessionOp(key, async () => {
        try {
          if (typeof sessionStorageArea.setAccessLevel === 'function') {
            await sessionStorageArea.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
          }
          await sessionStorageArea.set({ [key]: snapshotObj });
        } catch {
          // Keep in-memory Map fallback active if session storage is unavailable.
        }
      });
    }
  }

  async function readConnectToken(accountId, itemKey) {
    if (!numericId(accountId) || typeof itemKey !== 'string' || !itemKey) return null;
    const key = connectTokenStorageKey(accountId);
    const memMap = bmConnectTokenMemory.get(key);
    const cached = memMap?.get(itemKey);
    if (typeof cached === 'string' && cached) return cached;
    if (typeof sessionStorageArea?.get !== 'function') return null;
    return enqueueConnectSessionOp(key, async () => {
      const memAfterQueue = bmConnectTokenMemory.get(key);
      const cachedAfterQueue = memAfterQueue?.get(itemKey);
      if (typeof cachedAfterQueue === 'string' && cachedAfterQueue) return cachedAfterQueue;
      try {
        const stored = (await sessionStorageArea.get(key))?.[key];
        if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
        const nextMap = bmConnectTokenMemory.get(key) ?? new Map();
        for (const [k, v] of Object.entries(stored)) {
          if (typeof k === 'string' && k && typeof v === 'string' && v && !nextMap.has(k)) {
            nextMap.set(k, v);
          }
        }
        bmConnectTokenMemory.set(key, nextMap);
        const hit = nextMap.get(itemKey);
        return typeof hit === 'string' && hit ? hit : null;
      } catch {
        return null;
      }
    });
  }

  function removeConnectTokens(accountId, itemKeys) {
    if (!numericId(accountId) || !Array.isArray(itemKeys) || !itemKeys.length) return;
    const key = connectTokenStorageKey(accountId);
    const memMap = bmConnectTokenMemory.get(key);
    let removedAny = false;
    if (memMap) {
      for (const itemKey of itemKeys) {
        if (memMap.delete(itemKey)) removedAny = true;
      }
      if (memMap.size === 0) bmConnectTokenMemory.delete(key);
    }
    if (!removedAny && typeof sessionStorageArea?.get !== 'function') return;
    if (typeof sessionStorageArea?.set === 'function' || typeof sessionStorageArea?.remove === 'function') {
      void enqueueConnectSessionOp(key, async () => {
        try {
          let merged = bmConnectTokenMemory.get(key);
          if (!merged && typeof sessionStorageArea.get === 'function') {
            const stored = (await sessionStorageArea.get(key))?.[key];
            if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return;
            merged = new Map(Object.entries(stored));
          }
          if (!merged) return;
          for (const itemKey of itemKeys) merged.delete(itemKey);
          if (merged.size === 0) {
            bmConnectTokenMemory.delete(key);
            await sessionStorageArea.remove?.(key);
          } else {
            bmConnectTokenMemory.set(key, merged);
            await sessionStorageArea.set?.({ [key]: Object.fromEntries(merged) });
          }
        } catch {
          // Ignore session storage cleanup errors.
        }
      });
    }
  }

  const state = {
    loaded: false,
    loading: false,
    lastScope: null,
    businesses: [],
    selectedIds: new Set(),
    searchText: '',
    statusMessage: '默认保持留白与零自动请求，请点击右上角「更新」选择拉取范围。',
    progress: null
  };

  function notify() {
    for (const listener of [...listeners]) {
      try {
        listener(snapshot());
      } catch {
        // Keep controller resilient against UI listener errors.
      }
    }
  }

  function resolveAccountScope() {
    const accountContext = session?.contextForAccount
      ? session.contextForAccount()
      : deriveAccountContext(context);
    if (!accountContext) {
      return {
        ok: false,
        code: 'IDENTITY_UNVERIFIED',
        message: '请先核实当前 FB 账号会话上下文'
      };
    }
    const accountAdapter = session?.adapterForAccount
      ? session.adapterForAccount()
      : typeof adapterForAccount === 'function'
        ? adapterForAccount()
        : adapter;
    if (!accountAdapter) {
      return {
        ok: false,
        code: 'IDENTITY_UNVERIFIED',
        message: '当前账号缺少可用的传输适配器'
      };
    }
    return { ok: true, context: accountContext, adapter: accountAdapter };
  }

  function resolveBmScope(bmId) {
    if (!numericId(bmId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '目标 BM ID 须为纯数字' };
    }
    const bmContext = session?.contextForBm
      ? session.contextForBm(bmId)
      : deriveBmContext(context, bmId);
    if (!bmContext) {
      return {
        ok: false,
        code: 'IDENTITY_UNVERIFIED',
        message: `BM ${bmId} 不在当前已核实账号的关联 BM 列表中`
      };
    }
    const bmAdapter = session?.adapterForBm
      ? session.adapterForBm(bmId)
      : typeof adapterForBm === 'function'
        ? adapterForBm(bmId)
        : adapter;
    if (!bmAdapter) {
      return {
        ok: false,
        code: 'IDENTITY_UNVERIFIED',
        message: `BM ${bmId} 缺少可用的传输适配器`
      };
    }
    return { ok: true, context: bmContext, adapter: bmAdapter };
  }

  function ensureConnectQueue() {
    if (connectQueueEntry) return connectQueueEntry;
    const scope = resolveAccountScope();
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }

    const queue = openBatchQueue({
      context: scope.context,
      kind: 'bm_connect',
      storage,
      locks,
      clock,
      random,
      sessionSignal,
      platformStops: scope.adapter.platformStops,
      beforeSubmit: async (item, execCtx) => {
        const gate = requiredContracts(scope.adapter, ['readBmInvitation', 'acceptBmInvitation']);
        if (!gate.ok) return gate;
        const token = await readConnectToken(execCtx.accountId, item.itemKey);
        if (!token) {
          return {
            ok: false,
            code: 'AUTH_MISSING',
            message: '未找到会话中的邀请 token，请重新导入邀请链接（AUTH_MISSING）'
          };
        }
        return { ok: true, submitContext: { token } };
      },
      submit: async (item, execCtx, submitContext, meta) => {
        const token = submitContext?.token || (await readConnectToken(execCtx.accountId, item.itemKey));
        if (!token) {
          return { kind: 'item-error', reason: '会话中的邀请 token 已失效或缺失，请重新导入邀请链接' };
        }
        const passthrough = item.passthrough ?? {};
        const readRes = await scope.adapter.execute(
          'readBmInvitation',
          { token, ...passthrough },
          execCtx,
          { signal: sessionSignal }
        );
        if (!readRes.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res: readRes,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'submit',
            nativeUrl: 'https://business.facebook.com/latest/settings/',
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          if (readRes.code === 'IDENTITY_MISMATCH') {
            return { kind: 'item-error', reason: '受邀账号与当前登录账号不一致，已阻断接受' };
          }
          return classifyFailure(readRes);
        }

        const readData = readRes.data ?? {};
        const ssrViewerVerified =
          readData.identityVerificationMode === 'ssr-viewer-session' &&
          readData.identityMatched === true &&
          numericId(readData.viewerId) &&
          readData.viewerId === execCtx.accountId &&
          numericId(readData.businessId);
        const legacyInviteeVerified =
          readData.identityMatched === true &&
          numericId(readData.invitedUserId) &&
          readData.invitedUserId === execCtx.accountId;
        if (!ssrViewerVerified && !legacyInviteeVerified) {
          return { kind: 'item-error', reason: '受邀账号与当前登录账号不一致，已阻断接受' };
        }
        if (numericId(readData.businessId)) {
          businessIdByItemKey.set(item.itemKey, readData.businessId);
        }

        const inviteStatus = String(readData.status ?? '').toUpperCase();
        if (inviteStatus === 'ALREADY_MEMBER') {
          return { kind: 'success', reason: '已是成员', checked: true };
        }
        if (['EXPIRED', 'INVALID', 'REVOKED', 'ALREADY_ACCEPTED'].includes(inviteStatus)) {
          return { kind: 'item-error', reason: '过期/失效/已接受' };
        }

        const acceptRes = await scope.adapter.execute(
          'acceptBmInvitation',
          {
            token,
            ...passthrough,
            ...(numericId(readData.businessId) ? { businessId: readData.businessId } : {}),
            ...(typeof readData.inviteJoinId === 'string' && readData.inviteJoinId
              ? { inviteJoinId: readData.inviteJoinId }
              : {}),
            ...(typeof readData.inviteeEmail === 'string' && readData.inviteeEmail
              ? { inviteeEmail: readData.inviteeEmail }
              : {}),
            ...(typeof readData.userName === 'string' && readData.userName ? { userName: readData.userName } : {})
          },
          execCtx,
          { signal: sessionSignal }
        );
        if (!acceptRes.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res: acceptRes,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'submit',
            nativeUrl: 'https://business.facebook.com/latest/settings/',
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          if (acceptRes.code === 'INVITE_INVALID') {
            return { kind: 'item-error', reason: '过期/失效/已接受' };
          }
          return classifyFailure(acceptRes);
        }

        const acceptData = acceptRes.data ?? {};
        const targetBusinessId = numericId(acceptData.businessId)
          ? acceptData.businessId
          : (numericId(readData.businessId) ? readData.businessId : undefined);
        if (targetBusinessId) {
          businessIdByItemKey.set(item.itemKey, targetBusinessId);
        }

        if (acceptData.outcome === 'already_member') {
          return { kind: 'success', reason: '已是成员', checked: true };
        }
        if (acceptData.outcome === 'accepted' || acceptData.acknowledged === true) {
          return {
            kind: 'receipt',
            acknowledged: true,
            ...(targetBusinessId ? { receiptId: targetBusinessId } : {})
          };
        }
        return { kind: 'unknown', reason: '接受回执不明确，结果待核验' };
      },
      check: async (item, execCtx, _submitContext, meta) => {
        let targetBusinessId = numericId(item.receiptId)
          ? item.receiptId
          : businessIdByItemKey.get(item.itemKey);

        let consumedStatus = false;
        const token = await readConnectToken(execCtx.accountId, item.itemKey);
        if (!targetBusinessId && token) {
          const readRes = await scope.adapter.execute(
            'readBmInvitation',
            { token, ...(item.passthrough ?? {}) },
            execCtx,
            { signal: sessionSignal }
          );
          if (!readRes.ok) {
            const challengeRes = handleQueueSecurityChallenge({
              res: readRes,
              batchId: meta?.batchId,
              itemKey: item.itemKey,
              stage: 'check',
              checked: true,
              nativeUrl: 'https://business.facebook.com/latest/settings/',
              adapter: scope.adapter,
              context: execCtx,
              queue,
              opsQueue,
              openVerificationDrawer,
              sessionSignal
            });
            if (challengeRes) return challengeRes;
            if (readRes.code === 'IDENTITY_MISMATCH') {
              return { kind: 'item-error', reason: '受邀账号与当前登录账号不一致', checked: true };
            }
            return { ...classifyFailure(readRes), checked: true };
          }
          if (numericId(readRes.data?.businessId)) {
            targetBusinessId = readRes.data.businessId;
            businessIdByItemKey.set(item.itemKey, targetBusinessId);
          }
          const status = String(readRes.data?.status ?? '').toUpperCase();
          if (status === 'ALREADY_MEMBER') {
            return { kind: 'success', reason: '已是成员', checked: true };
          }
          if (['EXPIRED', 'INVALID', 'REVOKED', 'ALREADY_ACCEPTED'].includes(status)) {
            if (!targetBusinessId) {
              return { kind: 'item-error', reason: '过期/失效/已接受', checked: true };
            }
            consumedStatus = true;
          }
        }

        const listRes = await scope.adapter.execute(
          'listBusinesses',
          targetBusinessId ? { bmIds: [targetBusinessId] } : {},
          execCtx,
          { signal: sessionSignal }
        );
        if (!listRes.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res: listRes,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'check',
            checked: true,
            nativeUrl: 'https://business.facebook.com/latest/settings/',
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          return { ...classifyFailure(listRes), checked: true };
        }
        const items = Array.isArray(listRes.data?.items) ? listRes.data.items : [];
        if (targetBusinessId && items.some(bm => bm?.id === targetBusinessId)) {
          return { kind: 'success', reason: `已加入（BM ${targetBusinessId}）`, checked: true };
        }
        if (
          consumedStatus &&
          listRes.data?.complete !== false &&
          listRes.data?.page_info?.has_next_page !== true
        ) {
          return { kind: 'item-error', reason: '过期/失效/已接受', checked: true };
        }
        return { kind: 'unknown', reason: '暂未在 BM 列表中查到加入记录，结果待核验', checked: true };
      }
    });

    queue.subscribe(() => {
      const snap = queue.snapshot();
      const activeKeys = new Set();
      const terminalKeys = new Set();
      for (const batch of snap.batches ?? []) {
        for (const row of batch.items ?? []) {
          if (!row?.itemKey) continue;
          if (['queued', 'in-flight', 'unknown'].includes(row.status)) {
            activeKeys.add(row.itemKey);
          } else if (['success', 'failed', 'skipped', 'abandoned'].includes(row.status)) {
            terminalKeys.add(row.itemKey);
          }
        }
      }
      const keysToPurge = [...terminalKeys].filter(k => !activeKeys.has(k));
      if (keysToPurge.length > 0) {
        const memKey = connectTokenStorageKey(scope.context.accountId);
        const memMap = bmConnectTokenMemory.get(memKey);
        if (memMap && keysToPurge.some(k => memMap.has(k))) {
          removeConnectTokens(scope.context.accountId, keysToPurge);
        }
      }
    });

    opsQueue?.registerQueue({
      context: scope.context,
      kind: 'bm_connect',
      queue,
      bmLabel: '账号级作用域',
      onRetriggerChallenge: createChallengeRetriggerHandler({
        scope,
        queue,
        opsQueue,
        openVerificationDrawer,
        sessionSignal,
        nativeUrl: 'https://business.facebook.com/latest/settings/',
        runCheck: async (item, execCtx) => {
          const targetBusinessId = numericId(item.receiptId)
            ? item.receiptId
            : businessIdByItemKey.get(item.itemKey);
          if (!targetBusinessId) {
            return { kind: 'unknown', confirmedNotApplied: false };
          }
          const listRes = await scope.adapter.execute(
            'listBusinesses',
            { bmIds: [targetBusinessId] },
            execCtx,
            { signal: sessionSignal }
          );
          if (!listRes.ok) return listRes;
          const items = Array.isArray(listRes.data?.items) ? listRes.data.items : [];
          if (items.some(bm => bm?.id === targetBusinessId)) {
            return { kind: 'success', reason: `已加入（BM ${targetBusinessId}）` };
          }
          const complete = listRes.data?.complete !== false && listRes.data?.page_info?.has_next_page !== true;
          return { kind: 'unknown', confirmedNotApplied: complete };
        },
        runRetriggerSubmit: async (item, execCtx, { allowSecurityChallengeRetrigger }) => {
          const token = await readConnectToken(execCtx.accountId, item.itemKey);
          if (!token) {
            return { ok: false, code: 'AUTH_MISSING', message: '未找到会话中的邀请 token，请重新导入邀请链接' };
          }
          const passthrough = item.passthrough ?? {};
          const readRes = await scope.adapter.execute(
            'readBmInvitation',
            { token, ...passthrough },
            execCtx,
            { signal: sessionSignal }
          );
          if (!readRes.ok) return readRes;
          const readData = readRes.data ?? {};
          const ssrViewerVerified =
            readData.identityVerificationMode === 'ssr-viewer-session' &&
            readData.identityMatched === true &&
            numericId(readData.viewerId) &&
            readData.viewerId === execCtx.accountId &&
            numericId(readData.businessId);
          const legacyInviteeVerified =
            readData.identityMatched === true &&
            numericId(readData.invitedUserId) &&
            readData.invitedUserId === execCtx.accountId;
          if (!ssrViewerVerified && !legacyInviteeVerified) {
            return { ok: false, code: 'IDENTITY_MISMATCH', message: '受邀账号与当前登录账号不一致，已阻断接受' };
          }
          if (numericId(readData.businessId)) {
            businessIdByItemKey.set(item.itemKey, readData.businessId);
          }
          return scope.adapter.execute(
            'acceptBmInvitation',
            {
              token,
              ...passthrough,
              ...(numericId(readData.businessId) ? { businessId: readData.businessId } : {}),
              ...(typeof readData.inviteJoinId === 'string' && readData.inviteJoinId ? { inviteJoinId: readData.inviteJoinId } : {}),
              ...(typeof readData.inviteeEmail === 'string' && readData.inviteeEmail ? { inviteeEmail: readData.inviteeEmail } : {}),
              ...(typeof readData.userName === 'string' && readData.userName ? { userName: readData.userName } : {})
            },
            execCtx,
            { signal: sessionSignal, allowSecurityChallengeRetrigger, clearSecurityChallengeOnSuccess: true }
          );
        }
      })
    });

    connectQueueEntry = { queue, context: scope.context, adapter: scope.adapter };
    return connectQueueEntry;
  }

  function ensureInviteQueue(bmId) {
    const existing = inviteQueues.get(bmId);
    if (existing) return existing;

    const scope = resolveBmScope(bmId);
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }

    const queue = openBatchQueue({
      context: scope.context,
      kind: 'bm_invite',
      storage,
      locks,
      clock,
      random,
      sessionSignal,
      platformStops: scope.adapter.platformStops,
      beforeSubmit: () => requiredContracts(scope.adapter, ['inviteBmMember', 'listBmPeopleAndInvites']),
      submit: async (item, execCtx, _submitContext, meta) => {
        const res = await scope.adapter.execute(
          'inviteBmMember',
          { bmId: execCtx.bmId, email: item.email, role: item.role },
          execCtx,
          { signal: sessionSignal }
        );
        if (!res.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'submit',
            nativeUrl: `https://business.facebook.com/latest/settings/business_users?business_id=${execCtx.bmId}`,
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          return classifyFailure(res);
        }
        if (res.data?.outcome === 'pending_integrity_review' || isIntegrityReviewStatus(res.data?.roleRequestStatus)) {
          return {
            kind: 'success',
            reason: '已提交邀请，待平台完整性审核（须采取行动）'
          };
        }
        if (res.data?.acknowledged === true || numericId(res.data?.inviteId)) {
          return {
            kind: 'receipt',
            acknowledged: true,
            ...(numericId(res.data?.inviteId) ? { receiptId: res.data.inviteId } : {})
          };
        }
        return { kind: 'unknown', reason: '邀请回执不明确，结果待核验' };
      },
      check: async (item, execCtx, _submitContext, meta) => {
        const rosterRes = await scope.adapter.execute(
          'listBmPeopleAndInvites',
          { bmId: execCtx.bmId },
          execCtx,
          { signal: sessionSignal }
        );
        if (!rosterRes.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res: rosterRes,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'check',
            checked: true,
            nativeUrl: `https://business.facebook.com/latest/settings/business_users?business_id=${execCtx.bmId}`,
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          return { ...classifyFailure(rosterRes), checked: true };
        }
        if (rosterRes.data?.complete !== true || rosterRes.data?.page_info?.has_next_page !== false) {
          return { kind: 'unknown', reason: '成员与邀请分页未完整，结果待核验', checked: true };
        }
        const emailLower = String(item.email ?? '').toLowerCase();
        const expectedRole = item.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE';
        const rows = Array.isArray(rosterRes.data?.items) ? rosterRes.data.items : [];
        const matchedRows = rows.filter(row =>
          [row?.email, row?.invitedEmail, row?.pendingEmail, row?.actionsEmail]
            .filter(v => typeof v === 'string' && v.trim())
            .some(v => v.trim().toLowerCase() === emailLower)
        );
        if (matchedRows.length > 0) {
          const inviteMatch = matchedRows.find(
            row => row?.kind === 'invite' || isPendingInviteStatus(row?.roleRequestStatus)
          );
          if (inviteMatch) {
            const inviteRole = inferBmMemberRole(inviteMatch);
            if (inviteRole === null || inviteRole === expectedRole) {
              if (isIntegrityReviewStatus(inviteMatch.roleRequestStatus)) {
                return {
                  kind: 'success',
                  reason: `已提交邀请，待平台完整性审核（须采取行动 · ${BM_INVITE_ROLE_LABELS[expectedRole] || expectedRole}）`,
                  checked: true
                };
              }
              return {
                kind: 'success',
                reason: `已邀请，待接受（${BM_INVITE_ROLE_LABELS[expectedRole] || expectedRole}）`,
                checked: true
              };
            }
            return {
              kind: 'unknown',
              reason: `回查待处理邀请角色（${inviteRole}）与预期（${expectedRole}）不一致，结果待核验`,
              checked: true
            };
          }
          const memberMatch = matchedRows.find(row => row?.kind === 'member') ?? matchedRows[0];
          const memberRole = inferBmMemberRole(memberMatch);
          if (memberRole === expectedRole) {
            return {
              kind: 'success',
              reason: `已确认加入（${BM_INVITE_ROLE_LABELS[expectedRole] || expectedRole}）`,
              checked: true
            };
          }
          return {
            kind: 'unknown',
            reason: `成员当前权限（${memberRole || '未知'}）尚未升级为 ${BM_INVITE_ROLE_LABELS[expectedRole] || expectedRole}，结果待核验`,
            checked: true
          };
        }
        return { kind: 'unknown', reason: '暂未在待处理邀请列表中查到记录，结果待核验', checked: true };
      }
    });

    const bmLabel = scope.context.bmName ? `${scope.context.bmName}（${bmId}）` : bmId;
    opsQueue?.registerQueue({
      context: scope.context,
      kind: 'bm_invite',
      queue,
      bmLabel,
      onRetriggerChallenge: createChallengeRetriggerHandler({
        scope,
        queue,
        opsQueue,
        openVerificationDrawer,
        sessionSignal,
        nativeUrl: `https://business.facebook.com/latest/settings/business_users?business_id=${bmId}`,
        runCheck: async (item, execCtx) => {
          const rosterRes = await scope.adapter.execute('listBmPeopleAndInvites', { bmId: execCtx.bmId }, execCtx, { signal: sessionSignal });
          if (!rosterRes.ok) return rosterRes;
          if (rosterRes.data?.complete !== true || rosterRes.data?.page_info?.has_next_page !== false) {
            return { kind: 'unknown', confirmedNotApplied: false };
          }
          const emailLower = String(item.email ?? '').toLowerCase();
          const rows = Array.isArray(rosterRes.data?.items) ? rosterRes.data.items : [];
          const matched = rows.some(row =>
            [row?.email, row?.invitedEmail, row?.pendingEmail, row?.actionsEmail]
              .filter(v => typeof v === 'string' && v.trim())
              .some(v => v.trim().toLowerCase() === emailLower)
          );
          return matched ? { kind: 'success' } : { kind: 'unknown', confirmedNotApplied: true };
        },
        runRetriggerSubmit: (item, execCtx, { allowSecurityChallengeRetrigger }) =>
          scope.adapter.execute(
            'inviteBmMember',
            { bmId: execCtx.bmId, email: item.email, role: item.role },
            execCtx,
            { signal: sessionSignal, allowSecurityChallengeRetrigger, clearSecurityChallengeOnSuccess: true }
          )
      })
    });

    const entry = { queue, context: scope.context, adapter: scope.adapter };
    inviteQueues.set(bmId, entry);
    return entry;
  }

  function checkActiveIdentityAndPlatform(scope, execCtx) {
    if (sessionSignal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换，已暂停移除批次' };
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
        message: '当前登录 FB 账号已切换，已熔断暂停移除批次，请重新核验'
      };
    }
    const stop = scope.adapter.platformStops?.current?.();
    if (stop) {
      return {
        ok: false,
        code: stop.code || 'PLATFORM_PAUSED',
        message: stop.message || '当前账号触发平台暂停，已暂停移除批次'
      };
    }
    return { ok: true };
  }

  function matchesRosterPerson(row, item) {
    if (!row || typeof row !== 'object') return false;
    const rowKind =
      row.kind === 'invite' ||
      row.typename === 'BusinessRoleRequest' ||
      isPendingInviteStatus(row.roleRequestStatus)
        ? 'invite'
        : 'member';
    if (item.kind === 'invite') {
      return rowKind === 'invite' && String(row.id ?? '').trim() === String(item.inviteId ?? '').trim();
    }
    if (rowKind !== 'member') return false;
    const itemIds = new Set(
      [item.targetId, item.businessUserId, item.memberRowId]
        .map(v => String(v ?? '').trim())
        .filter(Boolean)
    );
    const rowIds = [row.id, row.businessUserID, row.businessUserId, row.userId]
      .map(v => String(v ?? '').trim())
      .filter(Boolean);
    return rowIds.some(id => itemIds.has(id));
  }

  function ensureRemoveMemberQueue(bmId) {
    const existing = removeMemberQueues.get(bmId);
    if (existing) return existing;

    const scope = resolveBmScope(bmId);
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }

    const queue = openBatchQueue({
      context: scope.context,
      kind: 'bm_remove_member',
      storage,
      locks,
      clock,
      random,
      sessionSignal,
      platformStops: scope.adapter.platformStops,
      beforeSubmit: async (item, execCtx) => {
        const activeCheck = checkActiveIdentityAndPlatform(scope, execCtx);
        if (!activeCheck.ok) return activeCheck;
        const selfRes = await resolveSelfContext(scope, execCtx.bmId, sessionSignal);
        if (!selfRes.ok) return selfRes;
        const effectiveCtx = { ...execCtx, ...selfRes.context };
        const checked = classifyBmRemovablePerson(item, effectiveCtx);
        if (checked.isCurrentAccount || !checked.removable) {
          return { ok: false, code: checked.blockCode || 'SELF_REMOVAL_BLOCKED', message: checked.blockReason };
        }
        return requiredContracts(
          scope.adapter,
          checked.kind === 'invite'
            ? ['cancelBmInvite', 'listBmPeopleAndInvites']
            : ['removeBmMember', 'listBmPeopleAndInvites']
        );
      },
      submit: async (item, execCtx, _submitContext, meta) => {
        const selfRes = await resolveSelfContext(scope, execCtx.bmId, sessionSignal);
        if (!selfRes.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res: selfRes,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'submit',
            nativeUrl: `https://business.facebook.com/latest/settings/business_users?business_id=${execCtx.bmId}`,
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          return classifyFailure(selfRes);
        }
        const effectiveCtx = { ...execCtx, ...selfRes.context };
        const checked = classifyBmRemovablePerson(item, effectiveCtx);
        if (!checked.removable) {
          return { kind: 'item-error', reason: checked.blockReason || '该记录受保护，禁止移除' };
        }
        if (checked.kind === 'invite') {
          const inviteId = checked.inviteId || checked.targetId;
          const res = await scope.adapter.execute(
            'cancelBmInvite',
            { bmId: execCtx.bmId, inviteId, id: inviteId },
            execCtx,
            { signal: sessionSignal }
          );
          if (!res.ok) {
            const challengeRes = handleQueueSecurityChallenge({
              res,
              batchId: meta?.batchId,
              itemKey: item.itemKey,
              stage: 'submit',
              nativeUrl: `https://business.facebook.com/latest/settings/business_users?business_id=${execCtx.bmId}`,
              adapter: scope.adapter,
              context: execCtx,
              queue,
              opsQueue,
              openVerificationDrawer,
              sessionSignal
            });
            if (challengeRes) return challengeRes;
            return classifyFailure(res);
          }
          if (res.data?.cancelled === true || res.data?.acknowledged === true || res.data?.success === true) {
            return { kind: 'receipt', acknowledged: true, receiptId: inviteId };
          }
          return { kind: 'unknown', reason: '取消邀请回执不明确，结果待核验' };
        }

        const businessUserId = checked.businessUserId || checked.targetId;
        const res = await scope.adapter.execute(
          'removeBmMember',
          {
            bmId: execCtx.bmId,
            businessUserId,
            memberId: checked.targetId,
            id: checked.memberRowId || checked.targetId,
            ...(checked.userId ? { userId: checked.userId } : {})
          },
          execCtx,
          { signal: sessionSignal }
        );
        if (!res.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'submit',
            nativeUrl: `https://business.facebook.com/latest/settings/business_users?business_id=${execCtx.bmId}`,
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          return classifyFailure(res);
        }
        if (
          res.data?.pendingApproval === true ||
          res.data?.outcome === 'pending_approval'
        ) {
          return {
            kind: 'receipt',
            acknowledged: true,
            receiptId: res.data?.reviewId || checked.targetId
          };
        }
        if (res.data?.removed === true || res.data?.acknowledged === true || res.data?.success === true) {
          return { kind: 'receipt', acknowledged: true, receiptId: checked.targetId };
        }
        return { kind: 'unknown', reason: '移除管理员回执不明确，结果待核验' };
      },
      check: async (item, execCtx, _submitContext, meta) => {
        const rosterRes = await scope.adapter.execute(
          'listBmPeopleAndInvites',
          { bmId: execCtx.bmId },
          execCtx,
          { signal: sessionSignal }
        );
        if (!rosterRes.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res: rosterRes,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'check',
            checked: true,
            nativeUrl: `https://business.facebook.com/latest/settings/business_users?business_id=${execCtx.bmId}`,
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          return { ...classifyFailure(rosterRes), checked: true };
        }
        if (rosterRes.data?.complete !== true || rosterRes.data?.page_info?.has_next_page !== false) {
          return {
            kind: 'unknown',
            reason: '成员与邀请分页未完整，无法确认移除结果，结果待核验',
            checked: true
          };
        }
        const rows = Array.isArray(rosterRes.data?.items) ? rosterRes.data.items : [];
        const matchedRow = rows.find(row => matchesRosterPerson(row, item)) ?? null;
        if (!matchedRow) {
          return {
            kind: 'success',
            reason: item.kind === 'invite' ? '已取消邀请（回查确认已消失）' : '已移除管理员（回查确认已消失）',
            checked: true
          };
        }
        const hasPendingRemovalSar = Array.isArray(matchedRow.pendingBusinessSars) &&
          matchedRow.pendingBusinessSars.some(
            sar => sar?.action_type === 'BUSINESS_REMOVE_USER' || sar?.actionType === 'BUSINESS_REMOVE_USER'
          );
        if (
          item.kind !== 'invite' &&
          (
            matchedRow.hasAdminRemovalUnderIntegrityReview === true ||
            matchedRow.has_admin_removal_under_integrity_review === true ||
            hasPendingRemovalSar
          )
        ) {
          return {
            kind: 'success',
            reason: '已提交移除审批请求，待另一位管理员批准',
            checked: true
          };
        }
        return {
          kind: 'unknown',
          reason: item.kind === 'invite'
            ? '回查仍存在该待处理邀请，结果待核验（Meta 服务端存在约 7–8 秒刷新延迟，可稍后点击「回查」确认）'
            : '回查仍存在该成员，结果待核验（Meta 服务端存在约 7–8 秒刷新延迟，可稍后点击「回查」确认）',
          checked: true
        };
      }
    });

    const bmLabel = scope.context.bmName ? `${scope.context.bmName}（${bmId}）` : bmId;
    opsQueue?.registerQueue({
      context: scope.context,
      kind: 'bm_remove_member',
      queue,
      bmLabel,
      onRetriggerChallenge: createChallengeRetriggerHandler({
        scope,
        queue,
        opsQueue,
        openVerificationDrawer,
        sessionSignal,
        nativeUrl: `https://business.facebook.com/latest/settings/business_users?business_id=${bmId}`,
        runCheck: async (item, execCtx) => {
          const rosterRes = await scope.adapter.execute('listBmPeopleAndInvites', { bmId: execCtx.bmId }, execCtx, { signal: sessionSignal });
          if (!rosterRes.ok) return rosterRes;
          if (rosterRes.data?.complete !== true || rosterRes.data?.page_info?.has_next_page !== false) {
            return { kind: 'unknown', confirmedNotApplied: false };
          }
          const rows = Array.isArray(rosterRes.data?.items) ? rosterRes.data.items : [];
          const matched = rows.find(row => matchesRosterPerson(row, item)) ?? null;
          return matched ? { kind: 'unknown', confirmedNotApplied: true } : { kind: 'success' };
        },
        runRetriggerSubmit: async (item, execCtx, { allowSecurityChallengeRetrigger }) => {
          const selfRes = await resolveSelfContext(scope, execCtx.bmId, sessionSignal);
          if (!selfRes.ok) return selfRes;
          const checked = classifyBmRemovablePerson(item, { ...execCtx, ...selfRes.context });
          if (!checked.removable) {
            return { ok: false, code: 'SELF_REMOVAL_BLOCKED', message: checked.blockReason || '该记录受保护，禁止移除' };
          }
          if (checked.kind === 'invite') {
            const inviteId = checked.inviteId || checked.targetId;
            return scope.adapter.execute(
              'cancelBmInvite',
              { bmId: execCtx.bmId, inviteId, id: inviteId },
              execCtx,
              { signal: sessionSignal, allowSecurityChallengeRetrigger, clearSecurityChallengeOnSuccess: true }
            );
          }
          const businessUserId = checked.businessUserId || checked.targetId;
          return scope.adapter.execute(
            'removeBmMember',
            {
              bmId: execCtx.bmId,
              businessUserId,
              memberId: checked.targetId,
              id: checked.memberRowId || checked.targetId,
              ...(checked.userId ? { userId: checked.userId } : {})
            },
            execCtx,
            { signal: sessionSignal, allowSecurityChallengeRetrigger, clearSecurityChallengeOnSuccess: true }
          );
        }
      })
    });

    const entry = { queue, context: scope.context, adapter: scope.adapter };
    removeMemberQueues.set(bmId, entry);
    return entry;
  }

  function ensureRemoveAdAccountQueue(bmId) {
    const existing = removeAdAccountQueues.get(bmId);
    if (existing) return existing;

    const scope = resolveBmScope(bmId);
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }

    const queue = openBatchQueue({
      context: scope.context,
      kind: 'bm_remove_ad_account',
      storage,
      locks,
      clock,
      random,
      sessionSignal,
      platformStops: scope.adapter.platformStops,
      beforeSubmit: (item, execCtx) => {
        const activeCheck = checkActiveIdentityAndPlatform(scope, execCtx);
        if (!activeCheck.ok) return activeCheck;
        const checked = classifyBmRemovableAdAccount(item);
        if (!checked.removable) {
          return { ok: false, code: checked.blockCode || 'OWNED_ASSET_PROTECTED', message: checked.blockReason };
        }
        return requiredContracts(scope.adapter, ['removeBmAdAccount', 'listBmAdAccounts']);
      },
      submit: async (item, execCtx, _submitContext, meta) => {
        const checked = classifyBmRemovableAdAccount(item);
        if (!checked.removable || checked.ownership !== 'client') {
          return { kind: 'item-error', reason: checked.blockReason || '本 BM 自有广告账户不可移出' };
        }
        const res = await scope.adapter.execute(
          'removeBmAdAccount',
          { bmId: execCtx.bmId, adAccountId: checked.adAccountId, ownership: 'client' },
          execCtx,
          { signal: sessionSignal }
        );
        if (!res.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'submit',
            nativeUrl: `https://business.facebook.com/latest/settings/ad_accounts?business_id=${execCtx.bmId}`,
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          return classifyFailure(res);
        }
        if (res.data?.removed === true || res.data?.acknowledged === true || res.data?.success === true) {
          return { kind: 'receipt', acknowledged: true, receiptId: checked.adAccountId };
        }
        return { kind: 'unknown', reason: '移除共享广告账户回执不明确，结果待核验' };
      },
      check: async (item, execCtx, _submitContext, meta) => {
        const listRes = await scope.adapter.execute(
          'listBmAdAccounts',
          { bmId: execCtx.bmId },
          execCtx,
          { signal: sessionSignal }
        );
        if (!listRes.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res: listRes,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'check',
            checked: true,
            nativeUrl: `https://business.facebook.com/latest/settings/ad_accounts?business_id=${execCtx.bmId}`,
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          return { ...classifyFailure(listRes), checked: true };
        }
        if (listRes.data?.complete !== true || listRes.data?.page_info?.has_next_page !== false) {
          return {
            kind: 'unknown',
            reason: '广告账户分页未完整，无法确认移除结果，结果待核验',
            checked: true
          };
        }
        const rawItems = Array.isArray(listRes.data?.items)
          ? listRes.data.items
          : [
              ...(Array.isArray(listRes.data?.owned) ? listRes.data.owned : []),
              ...(Array.isArray(listRes.data?.client) ? listRes.data.client : [])
            ];
        const stillPresent = rawItems.some(
          row => String(row?.adAccountId ?? row?.businessId ?? '').trim() === String(item.adAccountId ?? '').trim()
        );
        if (!stillPresent) {
          return {
            kind: 'success',
            reason: `已移出共享广告账户（${item.adAccountId}），回查确认已移除`,
            checked: true
          };
        }
        return {
          kind: 'unknown',
          reason: `回查仍存在广告账户 ${item.adAccountId}，结果待核验（Meta 服务端存在约 7–8 秒刷新延迟，可稍后点击「回查」确认）`,
          checked: true
        };
      }
    });

    const bmLabel = scope.context.bmName ? `${scope.context.bmName}（${bmId}）` : bmId;
    opsQueue?.registerQueue({
      context: scope.context,
      kind: 'bm_remove_ad_account',
      queue,
      bmLabel,
      onRetriggerChallenge: createChallengeRetriggerHandler({
        scope,
        queue,
        opsQueue,
        openVerificationDrawer,
        sessionSignal,
        nativeUrl: `https://business.facebook.com/latest/settings/ad_accounts?business_id=${bmId}`,
        runCheck: async (item, execCtx) => {
          const listRes = await scope.adapter.execute('listBmAdAccounts', { bmId: execCtx.bmId }, execCtx, { signal: sessionSignal });
          if (!listRes.ok) return listRes;
          if (listRes.data?.complete !== true || listRes.data?.page_info?.has_next_page !== false) {
            return { kind: 'unknown', confirmedNotApplied: false };
          }
          const rawItems = Array.isArray(listRes.data?.items)
            ? listRes.data.items
            : [
                ...(Array.isArray(listRes.data?.owned) ? listRes.data.owned : []),
                ...(Array.isArray(listRes.data?.client) ? listRes.data.client : [])
              ];
          const stillPresent = rawItems.some(
            row => String(row?.adAccountId ?? row?.businessId ?? '').trim() === String(item.adAccountId ?? '').trim()
          );
          return stillPresent ? { kind: 'unknown', confirmedNotApplied: true } : { kind: 'success' };
        },
        runRetriggerSubmit: (item, execCtx, { allowSecurityChallengeRetrigger }) => {
          const checked = classifyBmRemovableAdAccount(item);
          if (!checked.removable || checked.ownership !== 'client') {
            return Promise.resolve({ ok: false, code: 'OWNED_ASSET_PROTECTED', message: checked.blockReason || '本 BM 自有广告账户不可移出' });
          }
          return scope.adapter.execute(
            'removeBmAdAccount',
            { bmId: execCtx.bmId, adAccountId: checked.adAccountId, ownership: 'client' },
            execCtx,
            { signal: sessionSignal, allowSecurityChallengeRetrigger, clearSecurityChallengeOnSuccess: true }
          );
        }
      })
    });

    const entry = { queue, context: scope.context, adapter: scope.adapter };
    removeAdAccountQueues.set(bmId, entry);
    return entry;
  }

  async function updateBusinesses({ scope = 'all', bmIds = '', signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }

    let filterBmIds = null;
    if (scope === 'bmIds') {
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
      filterBmIds = parsed.ids;
    }

    const accountScope = resolveAccountScope();
    if (!accountScope.ok) return accountScope;

    state.loading = true;
    state.progress = { completed: 0, total: null, stageLabel: '正在拉取当前账号关联的 BM 列表…' };
    state.statusMessage = state.progress.stageLabel;
    notify();

    try {
      const res = await accountScope.adapter.execute(
        'listBusinesses',
        filterBmIds ? { bmIds: filterBmIds } : {},
        accountScope.context,
        {
          signal,
          onProgress: info => {
            if (signal?.aborted || sessionSignal?.aborted) return;
            const completed = Number.isSafeInteger(info?.completed) ? info.completed : 1;
            const itemCount = Number.isSafeInteger(info?.itemCount) ? info.itemCount : 0;
            const stageLabel = `正在拉取关联 BM（已读取第 ${completed} 页，累计 ${itemCount} 个 BM）…`;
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
        state.statusMessage = res.message || '读取 BM 列表失败';
        state.progress = { completed: state.progress?.completed ?? 0, total: null, stageLabel: state.statusMessage };
        return res;
      }

      const complete = res.data?.complete === true && res.data?.page_info?.has_next_page !== true;
      const rawItems = Array.isArray(res.data?.items) ? res.data.items : [];
      const items = rawItems
        .filter(item => numericId(item?.id))
        .map(item => ({
          id: item.id,
          name: typeof item.name === 'string' ? item.name : '',
          verificationStatus: item.verificationStatus ?? null,
          sharingEligibilityStatus: item.sharingEligibilityStatus ?? null,
          permittedRoles: Array.isArray(item.permittedRoles) ? [...item.permittedRoles] : []
        }));

      state.loaded = true;
      state.lastScope = { scope, bmIds };
      state.businesses = items;
      const validIds = new Set(items.map(bm => bm.id));
      for (const id of [...state.selectedIds]) {
        if (!validIds.has(id)) state.selectedIds.delete(id);
      }

      state.statusMessage = complete
        ? `已拉取 ${items.length} 个关联 BM（完整分页）`
        : `已拉取 ${items.length} 个关联 BM（分页完整性未知）`;
      state.progress = {
        completed: state.progress?.completed || 1,
        total: state.progress?.completed || 1,
        stageLabel: state.statusMessage
      };

      reportLoadedCounts?.({ businesses: items.length });
      return {
        ok: true,
        businesses: items,
        complete,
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

  function selectBm(bmId, checked = true) {
    if (!state.businesses.some(bm => bm.id === bmId)) return false;
    if (checked) state.selectedIds.add(bmId);
    else state.selectedIds.delete(bmId);
    notify();
    return true;
  }

  function selectAllVisible(checked = true) {
    for (const row of getFilteredBusinesses()) {
      if (checked) state.selectedIds.add(row.id);
      else state.selectedIds.delete(row.id);
    }
    notify();
  }

  function getFilteredBusinesses() {
    const query = state.searchText.trim().toLowerCase();
    if (!query) return state.businesses;
    return state.businesses.filter(row =>
      [row.name, row.id].some(field => String(field ?? '').toLowerCase().includes(query))
    );
  }

  function getSelectedBusinesses() {
    return state.businesses.filter(row => state.selectedIds.has(row.id));
  }

  async function reviewBmConnect(rawText) {
    const parsed = parseBmInvitationLinks(rawText);
    if (!parsed.ok) return parsed;
    if (!parsed.items.length) {
      return {
        ok: false,
        code: 'INVALID_INPUT',
        invalid: parsed.invalid,
        message: parsed.invalid.length
          ? parsed.invalid[0].reason
          : '请输入至少 1 条有效 BM 邀请链接'
      };
    }

    const accountScope = resolveAccountScope();
    if (!accountScope.ok) return accountScope;

    const { queue } = ensureConnectQueue();
    await queue.ready;

    const gate = requiredContracts(accountScope.adapter, ['readBmInvitation', 'acceptBmInvitation']);
    const tokenMap = new Map();
    const rows = parsed.items.map(item => {
      const overlapReason = queue.pendingReasonByKey(item.itemKey);
      const status = overlapReason ? 'skipped' : 'queued';
      if (status === 'queued') {
        tokenMap.set(item.itemKey, item.token);
      }
      return Object.freeze({
        itemKey: item.itemKey,
        title: item.title,
        lineNumber: item.lineNumber,
        fingerprint: item.fingerprint,
        passthrough: item.passthrough,
        passthroughKeys: Object.freeze(Object.keys(item.passthrough)),
        status,
        reason: overlapReason || '待核验并接受'
      });
    });

    const sendCount = rows.filter(row => row.status === 'queued').length;
    const canConfirm = gate.ok && sendCount > 0;
    const plan = Object.freeze({
      ok: true,
      rows: Object.freeze(rows),
      invalid: parsed.invalid,
      duplicateCount: parsed.duplicateCount,
      sendCount,
      skipCount: rows.length - sendCount,
      canConfirm,
      message: !gate.ok
        ? `接入 BM 写契约未就绪：${gate.message}`
        : sendCount > 0
          ? `已核对 ${rows.length} 条邀请链接（待提交 ${sendCount} 条，跳过 ${rows.length - sendCount} 条）`
          : '所选邀请链接均已在队列或结果待核验中，暂无可提交项'
    });
    connectPlanTokens.set(plan, tokenMap);
    return plan;
  }

  function confirmBmConnect(plan) {
    if (!plan?.ok || !plan.canConfirm || !Array.isArray(plan.rows)) {
      throw new Error('当前没有可提交的 BM 邀请链接，请重新核对');
    }
    const scope = resolveAccountScope();
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }
    const tokenMap = connectPlanTokens.get(plan);
    const tokenEntries = [];
    const sanitizedRows = plan.rows.map(row => {
      const { token: _droppedToken, ...rest } = row;
      if (rest.status === 'queued') {
        const resolvedToken = tokenMap?.get(rest.itemKey);
        if (typeof resolvedToken !== 'string' || !resolvedToken) {
          const err = new Error('邀请 token 未在当前内存会话中就绪，请重新导入邀请链接');
          err.code = 'AUTH_MISSING';
          throw err;
        }
        tokenEntries.push([rest.itemKey, resolvedToken]);
      }
      return rest;
    });
    const { queue } = ensureConnectQueue();
    writeConnectTokens(scope.context.accountId, tokenEntries);
    try {
      const batchId = queue.start(sanitizedRows);
      connectPlanTokens.delete(plan);
      return { batchId };
    } catch (error) {
      removeConnectTokens(
        scope.context.accountId,
        tokenEntries.map(([itemKey]) => itemKey)
      );
      throw error;
    }
  }

  async function reviewBmInvite({ bmIds, emailsText, role = 'EMPLOYEE', signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    if (!BM_INVITE_ROLES.includes(role)) {
      return { ok: false, code: 'INVALID_INPUT', message: '不支持的成员权限角色' };
    }

    const targetBms = Array.isArray(bmIds) && bmIds.length
      ? bmIds.map(id => {
          const hit = state.businesses.find(bm => bm.id === id);
          return hit || { id, name: '' };
        })
      : getSelectedBusinesses();

    if (!targetBms.length) {
      return { ok: false, code: 'EMPTY_SELECTION', message: '请先在 BM 表格中勾选至少 1 个目标 BM' };
    }

    const parsedEmails = parseBmInviteEmails(emailsText);
    if (!parsedEmails.ok) return parsedEmails;
    if (!parsedEmails.emails.length) {
      return {
        ok: false,
        code: 'INVALID_INPUT',
        invalid: parsedEmails.invalid,
        message: parsedEmails.invalid.length
          ? `邮箱格式无效：${parsedEmails.invalid.join('、')}`
          : '请输入至少 1 个有效邮箱'
      };
    }

    const groups = [];
    let totalSendCount = 0;
    let totalSkipCount = 0;

    for (const bm of targetBms) {
      if (signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '核对已取消' };
      }

      const scope = resolveBmScope(bm.id);
      if (!scope.ok) return scope;

      const { queue, context: bmContext, adapter: bmAdapter } = ensureInviteQueue(bm.id);
      await queue.ready;

      const rosterRes = await bmAdapter.execute(
        'listBmPeopleAndInvites',
        { bmId: bm.id },
        bmContext,
        { signal }
      );
      if (signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '核对已取消' };
      }
      if (!rosterRes.ok) {
        return {
          ok: false,
          code: rosterRes.code || 'READ_FAILED',
          bmId: bm.id,
          message: `BM ${bm.id} 写前防重预检失败：${rosterRes.message}`
        };
      }
      if (rosterRes.data?.complete !== true || rosterRes.data?.page_info?.has_next_page !== false) {
        return {
          ok: false,
          code: 'INCOMPLETE_ROSTER',
          bmId: bm.id,
          message: `BM ${bm.id} 成员与待处理邀请列表分页未完整（complete !== true），已阻断提交以防重复邀请`
        };
      }

      const rosterItems = Array.isArray(rosterRes.data?.items) ? rosterRes.data.items : [];
      let gate = requiredContracts(bmAdapter, ['inviteBmMember', 'listBmPeopleAndInvites']);
      if (gate.ok) {
        const inviteContract = bmAdapter.availability('inviteBmMember')?.data;
        const rawGraphRoles = inviteContract?.constants?.graphRoles;
        const effectiveGraphRoles =
          Array.isArray(rawGraphRoles) &&
          rawGraphRoles.length > 0 &&
          rawGraphRoles.every(r => r === 'EMPLOYEE' || r === 'ADMIN')
            ? rawGraphRoles
            : ['EMPLOYEE'];
        const needsGraphqlTaskIds =
          inviteContract?.channel === 'browser-session' &&
          (inviteContract?.strategy === 'graphql' ||
            (inviteContract?.strategy === 'graph' && !effectiveGraphRoles.includes(role)));
        if (
          needsGraphqlTaskIds &&
          (!Array.isArray(inviteContract?.constants?.roleTaskIds?.[role]) ||
            inviteContract.constants.roleTaskIds[role].length === 0)
        ) {
          gate = {
            ok: false,
            code: 'CONTRACT_UNCONFIGURED',
            message: `当前邀请契约缺少所选角色（${role}）的 task_id 配置，已保守阻断`
          };
        }
      }

      const rows = parsedEmails.emails.map(email => {
        const itemKey = `bm_invite:${bm.id}:${email}`;
        const classified = classifyBmInviteTarget(email, role, rosterItems);
        const overlapReason = classified.status === 'queued' ? queue.pendingReasonByKey(itemKey) : '';
        const status = overlapReason ? 'skipped' : classified.status;
        const reason = overlapReason || classified.reason;

        return Object.freeze({
          itemKey,
          title: `${email} · ${BM_INVITE_ROLE_LABELS[role]}`,
          bmId: bm.id,
          email,
          role,
          state: classified.state,
          status,
          reason
        });
      });

      const sendCount = rows.filter(row => row.status === 'queued').length;
      const skipCount = rows.length - sendCount;
      totalSendCount += sendCount;
      totalSkipCount += skipCount;

      groups.push(
        Object.freeze({
          bmId: bm.id,
          bmName: bm.name || bmContext.bmName || '',
          role,
          rows: Object.freeze(rows),
          sendCount,
          skipCount,
          canConfirm: Boolean(gate.ok && sendCount > 0),
          gateOk: gate.ok,
          gateMessage: gate.ok ? '' : gate.message
        })
      );
    }

    const canConfirm = groups.some(group => group.canConfirm);
    const unavailableGroup = groups.find(group => !group.gateOk);
    return Object.freeze({
      ok: true,
      role,
      roleLabel: BM_INVITE_ROLE_LABELS[role],
      splitCount: groups.length,
      groups: Object.freeze(groups),
      invalidEmails: parsedEmails.invalid,
      duplicateCount: parsedEmails.duplicateCount,
      totalSendCount,
      totalSkipCount,
      canConfirm,
      message: unavailableGroup
        ? `BM ${unavailableGroup.bmId} 增加授权契约未就绪：${unavailableGroup.gateMessage}`
        : totalSendCount > 0
          ? `已完成 ${groups.length} 个 BM 的写前防重预检（待提交 ${totalSendCount} 项，跳过 ${totalSkipCount} 项）`
          : '全部目标邮箱均已是同权限成员、已有待处理邀请或已在队列中'
    });
  }

  function confirmBmInvite(plan) {
    if (!plan?.ok || !Array.isArray(plan.groups) || !plan.canConfirm) {
      throw new Error('当前没有可提交的 BM 授权邀请批次，请重新核对');
    }
    const batches = [];
    for (const group of plan.groups) {
      if (!group.canConfirm) continue;
      const { queue } = ensureInviteQueue(group.bmId);
      const batchId = queue.start(group.rows);
      batches.push({
        bmId: group.bmId,
        bmName: group.bmName,
        role: group.role,
        batchId,
        sendCount: group.sendCount
      });
    }
    if (!batches.length) {
      throw new Error('没有符合提交条件的授权邀请批次');
    }
    return { batches };
  }

  function resolveSingleRemoveBm(bmId) {
    if (bmId !== undefined && bmId !== null && bmId !== '') {
      return validateRemoveAuthSelection([
        state.businesses.find(bm => bm.id === bmId) || { id: bmId, name: '' }
      ]);
    }
    return validateRemoveAuthSelection(getSelectedBusinesses());
  }

  async function loadBmPeopleAndInvites(bmId, { signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    const sel = resolveSingleRemoveBm(bmId);
    if (!sel.ok) return sel;

    const scope = resolveBmScope(sel.business.id);
    if (!scope.ok) return scope;

    const [res, selfRes] = await Promise.all([
      scope.adapter.execute(
        'listBmPeopleAndInvites',
        { bmId: sel.business.id },
        scope.context,
        { signal }
      ),
      resolveSelfContext(scope, sel.business.id, signal)
    ]);
    if (signal?.aborted || sessionSignal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '查询已取消' };
    }
    if (!selfRes.ok && GLOBAL_STOP_CODES.has(selfRes.code)) return selfRes;
    if (!res.ok) return res;
    if (!selfRes.ok) return selfRes;

    const complete = res.data?.complete === true && res.data?.page_info?.has_next_page !== true;
    const rawItems = Array.isArray(res.data?.items) ? res.data.items : [];
    const items = rawItems.map(row => classifyBmRemovablePerson(row, selfRes.context));
    const warning = complete
      ? ''
      : '分页未完整（complete !== true），当前仅展示已读取到的部分成员/邀请，请勿将空结果当作全量。';

    return {
      ok: true,
      bmId: sel.business.id,
      bmName: sel.business.name || scope.context.bmName || '',
      items: Object.freeze(items),
      complete,
      warning,
      message: complete
        ? `已读取 ${items.length} 条成员与待处理邀请（完整分页）`
        : `已读取 ${items.length} 条成员与待处理邀请（分页未完整告警）`
    };
  }

  async function reviewBmRemoveMembers({ bmId, items, signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    const sel = resolveSingleRemoveBm(bmId);
    if (!sel.ok) return sel;
    const targetBmId = sel.business.id;

    const scope = resolveBmScope(targetBmId);
    if (!scope.ok) return scope;

    const rawList = Array.isArray(items) ? items : [];
    if (!rawList.length) {
      return { ok: false, code: 'EMPTY_SELECTION', message: '请至少选择 1 位可移除的成员或待处理邀请' };
    }
    if (rawList.length > BM_REMOVE_MEMBER_MAX_ITEMS) {
      return {
        ok: false,
        code: 'MAX_ITEMS_EXCEEDED',
        maxItems: BM_REMOVE_MEMBER_MAX_ITEMS,
        message: `单批最多仅支持移除 ${BM_REMOVE_MEMBER_MAX_ITEMS} 项（当前已选 ${rawList.length} 项），请分批提交`
      };
    }

    const selfRes = await resolveSelfContext(scope, targetBmId, signal);
    if (signal?.aborted || sessionSignal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    if (!selfRes.ok) return selfRes;

    const deduped = [];
    const seenKeys = new Set();
    for (const raw of rawList) {
      const normalized = classifyBmRemovablePerson(raw, selfRes.context);
      if (normalized.isCurrentAccount) {
        return { ok: false, code: 'SELF_REMOVAL_BLOCKED', message: '禁止移除当前登录账号自身' };
      }
      if (normalized.isLastMv4bKeyAdmin) {
        return { ok: false, code: 'LAST_KEY_ADMIN_PROTECTED', message: '禁止移除最后一位关键管理员' };
      }
      if (!normalized.removable) {
        return {
          ok: false,
          code: normalized.blockCode || 'REMOVE_NOT_PERMITTED',
          message: normalized.blockReason || '存在不可移除的成员或邀请'
        };
      }
      if (seenKeys.has(normalized.selectionKey)) continue;
      seenKeys.add(normalized.selectionKey);
      deduped.push(normalized);
    }

    const requiredOps = ['listBmPeopleAndInvites'];
    if (deduped.some(row => row.kind === 'member')) requiredOps.push('removeBmMember');
    if (deduped.some(row => row.kind === 'invite')) requiredOps.push('cancelBmInvite');
    const gate = requiredContracts(scope.adapter, requiredOps);

    const { queue } = ensureRemoveMemberQueue(targetBmId);
    await queue.ready;

    const rows = deduped.map(row => {
      const itemKey = `bm_remove_member:${targetBmId}:${row.kind}:${row.targetId}`;
      const overlapReason = queue.pendingReasonByKey(itemKey);
      const status = overlapReason ? 'skipped' : 'queued';
      const displayLabel = row.name || row.email || row.targetId;
      return Object.freeze({
        itemKey,
        title: `${displayLabel}（${row.kind === 'invite' ? '取消邀请' : '移除成员'} · ${row.targetId}）`,
        kind: row.kind,
        bmId: targetBmId,
        id: row.id,
        memberRowId: row.memberRowId,
        businessUserID: row.businessUserID,
        businessUserId: row.businessUserId,
        userId: row.userId,
        inviteId: row.inviteId,
        targetId: row.targetId,
        name: row.name,
        email: row.email,
        invitedEmail: row.invitedEmail,
        pendingEmail: row.pendingEmail,
        actionsEmail: row.actionsEmail,
        role: row.role,
        roleSummary: row.roleSummary,
        isSelf: false,
        isLastMv4bKeyAdmin: false,
        canViewerRemoveResult: row.canViewerRemoveResult,
        isInvitationCancellable: row.isInvitationCancellable,
        status,
        reason: overlapReason || (row.kind === 'invite' ? '待取消邀请' : '待移除成员')
      });
    });

    const sendCount = rows.filter(row => row.status === 'queued').length;
    const skipCount = rows.length - sendCount;
    const canConfirm = Boolean(gate.ok && sendCount > 0);
    const bmName = sel.business.name || scope.context.bmName || '';

    return Object.freeze({
      ok: true,
      kind: 'bm_remove_member',
      bmId: targetBmId,
      bmName,
      operationLabel: '删除管理员',
      rows: Object.freeze(rows),
      sendCount,
      skipCount,
      canConfirm,
      gateOk: gate.ok,
      gateMessage: gate.ok ? '' : gate.message,
      message: !gate.ok
        ? `删除管理员写契约未就绪：${gate.message}`
        : sendCount > 0
          ? `已核对 ${rows.length} 项（待移除 ${sendCount} 项，跳过 ${skipCount} 项），请二次确认后提交`
          : '所选项均已在队列或结果待核验中，暂无可提交项'
    });
  }

  function confirmBmRemoveMembers(plan) {
    if (!plan?.ok || plan.kind !== 'bm_remove_member' || !plan.canConfirm || !Array.isArray(plan.rows) || !plan.rows.length) {
      throw new Error('当前没有可提交的删除管理员批次，请重新核对');
    }
    if (plan.rows.length > BM_REMOVE_MEMBER_MAX_ITEMS) {
      const err = new Error(`单批最多仅支持移除 ${BM_REMOVE_MEMBER_MAX_ITEMS} 项，请分批提交`);
      err.code = 'MAX_ITEMS_EXCEEDED';
      throw err;
    }
    const scope = resolveBmScope(plan.bmId);
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }
    const activeCheck = checkActiveIdentityAndPlatform(scope, scope.context);
    if (!activeCheck.ok) {
      const err = new Error(activeCheck.message);
      err.code = activeCheck.code;
      throw err;
    }
    const effectiveContext = enrichContextWithSelf(scope.context, plan.bmId);
    for (const row of plan.rows) {
      if (row.status === 'skipped') continue;
      const checked = classifyBmRemovablePerson(row, effectiveContext);
      if (!checked.removable) {
        const err = new Error(checked.blockReason || '存在受保护或不可移除的成员');
        err.code = checked.blockCode || 'SELF_REMOVAL_BLOCKED';
        throw err;
      }
    }
    const { queue } = ensureRemoveMemberQueue(plan.bmId);
    const batchId = queue.start(plan.rows);
    return {
      batchId,
      bmId: plan.bmId,
      bmName: plan.bmName,
      sendCount: plan.sendCount
    };
  }

  async function loadBmAdAccounts(bmId, { signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    const sel = resolveSingleRemoveBm(bmId);
    if (!sel.ok) return sel;

    const scope = resolveBmScope(sel.business.id);
    if (!scope.ok) return scope;

    const res = await scope.adapter.execute(
      'listBmAdAccounts',
      { bmId: sel.business.id },
      scope.context,
      { signal }
    );
    if (signal?.aborted || sessionSignal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '查询已取消' };
    }
    if (!res.ok) return res;

    const complete = res.data?.complete === true && res.data?.page_info?.has_next_page !== true;
    const ownedRaw = Array.isArray(res.data?.owned) ? res.data.owned : [];
    const clientRaw = Array.isArray(res.data?.client) ? res.data.client : [];
    const itemsRaw = Array.isArray(res.data?.items) ? res.data.items : [];

    const byId = new Map();
    for (const raw of [...ownedRaw, ...itemsRaw, ...clientRaw]) {
      const classified = classifyBmRemovableAdAccount(raw);
      if (!classified.adAccountId) continue;
      const existing = byId.get(classified.adAccountId);
      if (!existing || (existing.ownership !== 'owned' && classified.ownership === 'owned')) {
        byId.set(classified.adAccountId, classified);
      }
    }

    const items = [...byId.values()];
    const owned = items.filter(row => row.ownership === 'owned');
    const client = items.filter(row => row.ownership === 'client');
    const warning = complete
      ? ''
      : '分页未完整（complete !== true），当前仅展示已读取到的部分广告账户。';

    return {
      ok: true,
      bmId: sel.business.id,
      bmName: sel.business.name || scope.context.bmName || '',
      items: Object.freeze(items),
      owned: Object.freeze(owned),
      client: Object.freeze(client),
      complete,
      warning,
      message: complete
        ? `已读取 ${items.length} 个广告账户（自有 ${owned.length} 个不可移出，共享 ${client.length} 个）`
        : `已读取 ${items.length} 个广告账户（分页未完整告警）`
    };
  }

  async function reviewBmRemoveAdAccounts({ bmId, items, signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    const sel = resolveSingleRemoveBm(bmId);
    if (!sel.ok) return sel;
    const targetBmId = sel.business.id;

    const scope = resolveBmScope(targetBmId);
    if (!scope.ok) return scope;

    const rawList = Array.isArray(items) ? items : [];
    if (!rawList.length) {
      return { ok: false, code: 'EMPTY_SELECTION', message: '请至少选择 1 个共享广告账户' };
    }
    if (rawList.length > BM_REMOVE_AD_ACCOUNT_MAX_ITEMS) {
      return {
        ok: false,
        code: 'MAX_ITEMS_EXCEEDED',
        maxItems: BM_REMOVE_AD_ACCOUNT_MAX_ITEMS,
        message: `单批最多仅支持移出 ${BM_REMOVE_AD_ACCOUNT_MAX_ITEMS} 个广告账户（当前已选 ${rawList.length} 个），请分批提交`
      };
    }

    const deduped = [];
    const seenKeys = new Set();
    for (const raw of rawList) {
      const normalized = classifyBmRemovableAdAccount(raw);
      if (normalized.ownership === 'owned') {
        return { ok: false, code: 'OWNED_ASSET_PROTECTED', message: '本 BM 自有资产不可移出' };
      }
      if (!normalized.removable) {
        return {
          ok: false,
          code: normalized.blockCode || 'INVALID_INPUT',
          message: normalized.blockReason || '存在不可移出的广告账户'
        };
      }
      if (seenKeys.has(normalized.selectionKey)) continue;
      seenKeys.add(normalized.selectionKey);
      deduped.push(normalized);
    }

    const gate = requiredContracts(scope.adapter, ['removeBmAdAccount', 'listBmAdAccounts']);
    const { queue } = ensureRemoveAdAccountQueue(targetBmId);
    await queue.ready;

    const rows = deduped.map(row => {
      const itemKey = `bm_remove_ad_account:${targetBmId}:${row.adAccountId}`;
      const overlapReason = queue.pendingReasonByKey(itemKey);
      const status = overlapReason ? 'skipped' : 'queued';
      return Object.freeze({
        itemKey,
        title: `${row.name || '未命名广告账户'}（${row.adAccountId}）`,
        bmId: targetBmId,
        adAccountId: row.adAccountId,
        name: row.name,
        ownership: 'client',
        status,
        reason: overlapReason || '待移出共享访问权限'
      });
    });

    const sendCount = rows.filter(row => row.status === 'queued').length;
    const skipCount = rows.length - sendCount;
    const canConfirm = Boolean(gate.ok && sendCount > 0);
    const bmName = sel.business.name || scope.context.bmName || '';

    return Object.freeze({
      ok: true,
      kind: 'bm_remove_ad_account',
      bmId: targetBmId,
      bmName,
      operationLabel: '删除广告账户',
      rows: Object.freeze(rows),
      sendCount,
      skipCount,
      canConfirm,
      gateOk: gate.ok,
      gateMessage: gate.ok ? '' : gate.message,
      message: !gate.ok
        ? `删除广告账户写契约未就绪：${gate.message}`
        : sendCount > 0
          ? `已核对 ${rows.length} 个共享广告账户（待移出 ${sendCount} 个，跳过 ${skipCount} 个），请二次确认后提交`
          : '所选广告账户均已在队列或结果待核验中，暂无可提交项'
    });
  }

  function confirmBmRemoveAdAccounts(plan) {
    if (!plan?.ok || plan.kind !== 'bm_remove_ad_account' || !plan.canConfirm || !Array.isArray(plan.rows) || !plan.rows.length) {
      throw new Error('当前没有可提交的删除广告账户批次，请重新核对');
    }
    if (plan.rows.length > BM_REMOVE_AD_ACCOUNT_MAX_ITEMS) {
      const err = new Error(`单批最多仅支持移出 ${BM_REMOVE_AD_ACCOUNT_MAX_ITEMS} 个广告账户，请分批提交`);
      err.code = 'MAX_ITEMS_EXCEEDED';
      throw err;
    }
    const scope = resolveBmScope(plan.bmId);
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }
    const activeCheck = checkActiveIdentityAndPlatform(scope, scope.context);
    if (!activeCheck.ok) {
      const err = new Error(activeCheck.message);
      err.code = activeCheck.code;
      throw err;
    }
    for (const row of plan.rows) {
      if (row.status === 'skipped') continue;
      const checked = classifyBmRemovableAdAccount(row);
      if (!checked.removable || checked.ownership !== 'client') {
        const err = new Error(checked.blockReason || '本 BM 自有资产不可移出');
        err.code = checked.blockCode || 'OWNED_ASSET_PROTECTED';
        throw err;
      }
    }
    const { queue } = ensureRemoveAdAccountQueue(plan.bmId);
    const batchId = queue.start(plan.rows);
    return {
      batchId,
      bmId: plan.bmId,
      bmName: plan.bmName,
      sendCount: plan.sendCount
    };
  }

  function ensureAddPageQueue(bmId) {
    const existing = addPageQueues.get(bmId);
    if (existing) return existing;

    const scope = resolveBmScope(bmId);
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }

    const queue = openBatchQueue({
      context: scope.context,
      kind: 'bm_add_page',
      storage,
      locks,
      clock,
      random,
      sessionSignal,
      platformStops: scope.adapter.platformStops,
      beforeSubmit: (item, execCtx) => {
        const activeCheck = checkActiveIdentityAndPlatform(scope, execCtx);
        if (!activeCheck.ok) return activeCheck;
        if (execCtx.bmId !== item.bmId || (session && !session.contextForBm(execCtx.bmId))) {
          return {
            ok: false,
            code: 'IDENTITY_UNVERIFIED',
            message: `目标 BM ${item.bmId} 不在当前已核实身份作用域内，已暂停`
          };
        }
        if (item.dualIdVerified !== true || !numericId(item.profileId) || !numericId(item.pageInternalId)) {
          return {
            ok: false,
            code: 'INVALID_INPUT',
            message: '未完成双 ID 五项互证的主页禁止进入提交队列'
          };
        }
        const writeOp = item.mode === 'request' ? 'requestBmPageAccess' : 'claimBmPage';
        return requiredContracts(scope.adapter, [writeOp, 'resolveBmPage']);
      },
      submit: async (item, execCtx, _submitContext, meta) => {
        if (item.dualIdVerified !== true || !numericId(item.profileId) || !numericId(item.pageInternalId)) {
          return { kind: 'item-error', reason: '双 ID 五项互证未通过，已阻断写入' };
        }
        const isRequest = item.mode === 'request';
        const res = await scope.adapter.execute(
          isRequest ? 'requestBmPageAccess' : 'claimBmPage',
          isRequest
            ? {
                bmId: execCtx.bmId,
                profileId: item.profileId,
                pageInternalId: item.pageInternalId,
                dualIdVerified: true,
                variant: item.variant,
                permissionKeys: item.permissionKeys
              }
            : {
                bmId: execCtx.bmId,
                profileId: item.profileId,
                pageInternalId: item.pageInternalId,
                dualIdVerified: true
              },
          execCtx,
          { signal: sessionSignal }
        );
        if (!res.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'submit',
            nativeUrl: bmPagesNativeSettingsUrl(execCtx.bmId),
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          return classifyFailure(res);
        }

        const outcome = res.data?.outcome;
        if (outcome === 'pending_approval') {
          return { kind: 'success', reason: '已提交申请，待原主页方审批' };
        }
        if ((!isRequest && outcome === 'claimed') || (isRequest && outcome === 'approved')) {
          return {
            kind: 'receipt',
            acknowledged: true,
            receiptId: item.pageInternalId
          };
        }
        return { kind: 'unknown', reason: '增加主页回执不明确，结果待核验' };
      },
      check: async (item, execCtx, _submitContext, meta) => {
        const readRes = await scope.adapter.execute(
          'resolveBmPage',
          {
            bmId: execCtx.bmId,
            profileId: item.profileId,
            pageInternalId: item.pageInternalId,
            readback: true
          },
          execCtx,
          { signal: sessionSignal }
        );
        if (!readRes.ok) {
          const challengeRes = handleQueueSecurityChallenge({
            res: readRes,
            batchId: meta?.batchId,
            itemKey: item.itemKey,
            stage: 'check',
            checked: true,
            nativeUrl: bmPagesNativeSettingsUrl(execCtx.bmId),
            adapter: scope.adapter,
            context: execCtx,
            queue,
            opsQueue,
            openVerificationDrawer,
            sessionSignal
          });
          if (challengeRes) return challengeRes;
          return { ...classifyFailure(readRes), checked: true };
        }

        const data = readRes.data ?? {};
        if (
          data.dualIdVerified !== true ||
          data.profileId !== item.profileId ||
          data.pageInternalId !== item.pageInternalId
        ) {
          return { kind: 'unknown', reason: '写后回查双 ID 互证未通过，结果待核验', checked: true };
        }

        if (item.mode === 'request') {
          if (data.accessStatus === 'pending_approval') {
            return { kind: 'success', reason: '已提交申请，待原主页方审批', checked: true };
          }
          if (
            data.ownerBusiness?.id === execCtx.bmId ||
            data.accessStatus === 'approved' ||
            data.hasTargetBmAccess === true
          ) {
            return {
              kind: 'success',
              reason: `申请访问权限已自动获批并回查确认（内部 Page ID ${item.pageInternalId}）`,
              checked: true
            };
          }
          return { kind: 'unknown', reason: '写后回查尚未确认主页访问权限状态，结果待核验', checked: true };
        }

        if (data.ownerBusiness?.id === execCtx.bmId) {
          return {
            kind: 'success',
            reason: `已认领并回查确认归属 BM ${execCtx.bmId}（内部 Page ID ${item.pageInternalId}）`,
            checked: true
          };
        }
        return { kind: 'unknown', reason: '写后回查尚未确认该主页归属当前 BM，结果待核验', checked: true };
      }
    });

    queue.subscribe(() => {
      const snap = queue.snapshot();
      for (const batch of snap.batches ?? []) {
        if (batch.status === 'finished' || batch.status === 'abandoned') {
          opsQueue?.clearActiveChallenge?.(batch.id);
        }
      }
    });

    const bmLabel = scope.context.bmName ? `${scope.context.bmName}（${bmId}）` : bmId;
    opsQueue?.registerQueue({
      context: scope.context,
      kind: 'bm_add_page',
      queue,
      bmLabel,
      onRetriggerChallenge: createChallengeRetriggerHandler({
        scope,
        queue,
        opsQueue,
        openVerificationDrawer,
        sessionSignal,
        nativeUrl: bmPagesNativeSettingsUrl(bmId),
        runCheck: async (item, execCtx) => {
          const readRes = await scope.adapter.execute(
            'resolveBmPage',
            { bmId: execCtx.bmId, profileId: item.profileId, pageInternalId: item.pageInternalId, readback: true },
            execCtx,
            { signal: sessionSignal }
          );
          if (!readRes.ok) return readRes;
          const data = readRes.data ?? {};
          if (data.dualIdVerified !== true || data.profileId !== item.profileId || data.pageInternalId !== item.pageInternalId) {
            return { kind: 'unknown', confirmedNotApplied: false };
          }
          const applied = item.mode === 'request'
            ? (data.accessStatus === 'pending_approval' || data.accessStatus === 'approved' || data.ownerBusiness?.id === execCtx.bmId || data.hasTargetBmAccess === true)
            : (data.ownerBusiness?.id === execCtx.bmId);
          return applied ? { kind: 'success' } : { kind: 'unknown', confirmedNotApplied: true };
        },
        runRetriggerSubmit: (item, execCtx, { allowSecurityChallengeRetrigger }) => {
          if (item.dualIdVerified !== true || !numericId(item.profileId) || !numericId(item.pageInternalId)) {
            return Promise.resolve({ ok: false, code: 'INVALID_INPUT', message: '双 ID 五项互证未通过，已阻断写入' });
          }
          const isRequest = item.mode === 'request';
          return scope.adapter.execute(
            isRequest ? 'requestBmPageAccess' : 'claimBmPage',
            isRequest
              ? {
                  bmId: execCtx.bmId,
                  profileId: item.profileId,
                  pageInternalId: item.pageInternalId,
                  dualIdVerified: true,
                  variant: item.variant,
                  permissionKeys: item.permissionKeys
                }
              : {
                  bmId: execCtx.bmId,
                  profileId: item.profileId,
                  pageInternalId: item.pageInternalId,
                  dualIdVerified: true
                },
            execCtx,
            { signal: sessionSignal, allowSecurityChallengeRetrigger, clearSecurityChallengeOnSuccess: true }
          );
        }
      })
    });

    const entry = { queue, context: scope.context, adapter: scope.adapter };
    addPageQueues.set(bmId, entry);
    return entry;
  }

  function resolveSingleAddAssetBm(bmId) {
    if (bmId !== undefined && bmId !== null && bmId !== '') {
      return validateAddAssetSelection([
        state.businesses.find(bm => bm.id === bmId) || { id: bmId, name: '' }
      ]);
    }
    return validateAddAssetSelection(getSelectedBusinesses());
  }

  async function reviewBmAddPages({ bmId, mode = 'claim', rawInput, permissionKeys, signal } = {}) {
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    if (!BM_ADD_PAGE_MODES.includes(mode)) {
      return { ok: false, code: 'INVALID_INPUT', message: '不支持的增加主页操作分支' };
    }
    const sel = resolveSingleAddAssetBm(bmId);
    if (!sel.ok) return sel;
    const targetBmId = sel.business.id;

    const scope = resolveBmScope(targetBmId);
    if (!scope.ok) return scope;

    const hasExplicitPermissionKeys = Array.isArray(permissionKeys) && permissionKeys.length > 0;
    const normalizedKeys =
      mode === 'request'
        ? (hasExplicitPermissionKeys
            ? permissionKeys.map(k => String(k ?? '').trim().toUpperCase()).filter(Boolean)
            : [])
        : [];

    const parsed = parseBmAddPageTargets(rawInput);
    if (!parsed.ok) return parsed;
    if (!parsed.items.length) {
      return {
        ok: false,
        code: 'INVALID_INPUT',
        invalid: parsed.invalid,
        message: parsed.invalid.length ? parsed.invalid[0].reason : '请输入至少 1 个公共主页 ID 或主页链接'
      };
    }

    const { queue, context: bmContext, adapter: bmAdapter } = ensureAddPageQueue(targetBmId);
    await queue.ready;

    const writeOp = mode === 'request' ? 'requestBmPageAccess' : 'claimBmPage';
    const gate = requiredContracts(bmAdapter, ['resolveBmPage', writeOp]);

    const rows = [];
    const seenResolvedProfileIds = new Set();
    let resolvedDuplicateCount = 0;
    for (const target of parsed.items) {
      if (signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '核对已取消' };
      }

      const resolveInput = target.sourceKind === 'id'
        ? { bmId: targetBmId, query: target.rawInput, rawId: target.rawInput }
        : { bmId: targetBmId, profileId: target.profileId, query: target.query };
      const resolveRes = await bmAdapter.execute(
        'resolveBmPage',
        resolveInput,
        bmContext,
        { signal }
      );
      if (signal?.aborted || sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '核对已取消' };
      }

      if (!resolveRes.ok) {
        if (GLOBAL_STOP_CODES.has(resolveRes.code)) {
          return {
            ok: false,
            code: resolveRes.code,
            message: resolveRes.message || '当前操作环境已暂停，请先完成核验',
            retryAt: resolveRes.retryAt
          };
        }
        const fallbackItemKey = `bm_add_page:${targetBmId}:${mode}:${target.rawInput}`;
        rows.push(
          Object.freeze({
            itemKey: fallbackItemKey,
            title: target.sourceKind === 'id' ? `主页 ID ${target.rawInput}` : `Profile ${target.profileId}`,
            bmId: targetBmId,
            mode,
            profileId: target.profileId,
            pageInternalId: '',
            dualIdVerified: false,
            pageName: '',
            variant: '',
            ownerBmId: '',
            ownerBmName: '',
            permissionKeys: Object.freeze([...normalizedKeys]),
            status: 'blocked',
            reason: resolveRes.message || '双 ID 解析失败，已阻断提交'
          })
        );
        continue;
      }

      const data = resolveRes.data ?? {};
      const resolvedProfileId = numericId(data.profileId) ? data.profileId : '';
      const pageInternalId = numericId(data.pageInternalId) ? data.pageInternalId : '';
      const inputMatchesResolved = target.sourceKind === 'id'
        ? (resolvedProfileId === target.rawInput || pageInternalId === target.rawInput)
        : (resolvedProfileId === target.profileId);
      const dualIdVerified = data.dualIdVerified === true && Boolean(resolvedProfileId) && Boolean(pageInternalId) && inputMatchesResolved;
      const canonicalProfileId = resolvedProfileId || target.profileId;
      if (dualIdVerified && seenResolvedProfileIds.has(canonicalProfileId)) {
        resolvedDuplicateCount += 1;
        continue;
      }
      if (dualIdVerified) {
        seenResolvedProfileIds.add(canonicalProfileId);
      }
      const itemKey = `bm_add_page:${targetBmId}:${mode}:${canonicalProfileId}`;
      const pageName = typeof data.name === 'string' ? data.name.trim() : '';
      const variant = String(data.variant ?? data.businessObjectAssetTypeVariant ?? '').trim();
      const ownerBmId = numericId(data.ownerBusiness?.id) ? data.ownerBusiness.id : '';
      const ownerBmName = typeof data.ownerBusiness?.name === 'string' ? data.ownerBusiness.name.trim() : '';
      const permissionToClaim = String(data.permissionToClaim ?? '').trim().toUpperCase();
      const title = pageName
        ? `${pageName}（Profile ${canonicalProfileId} / Page ${pageInternalId || '—'}）`
        : `Profile ${canonicalProfileId} / Page ${pageInternalId || '—'}`;

      const rowPermissionKeys =
        mode === 'request'
          ? (hasExplicitPermissionKeys
              ? normalizedKeys
              : variant === 'PROFILE_PLUS_DELEGATE_PAGE'
                ? ['FULL_CONTROL']
                : ['ANALYZE', 'ADVERTISE'])
          : [];
      let status = 'queued';
      let reason = mode === 'claim' ? '双 ID 互证通过 · 待获取归属权' : '双 ID 互证通过 · 待申请访问权限';

      if (!dualIdVerified) {
        status = 'blocked';
        reason = '双 ID 五项互证未通过，已阻断提交';
      } else if (ownerBmId === targetBmId) {
        status = 'skipped';
        reason = '已归属当前 BM，已自动跳过';
      } else if (mode === 'claim' && ownerBmId && ownerBmId !== targetBmId) {
        status = 'blocked';
        reason = `主页已归属其他 BM（${ownerBmName ? `${ownerBmName} · ` : ''}${ownerBmId}），不可直接认领，请改用「申请访问权限」`;
      } else if (mode === 'claim' && permissionToClaim && permissionToClaim !== 'APPROVED') {
        status = 'blocked';
        reason = `当前账号无权认领该主页（${permissionToClaim}），已阻断`;
      } else if (mode === 'request' && data.accessStatus === 'approved') {
        status = 'skipped';
        reason = '当前 BM 已获批访问该主页，已自动跳过';
      } else if (mode === 'request' && data.accessStatus === 'pending_approval') {
        status = 'skipped';
        reason = '已有待审批的主页访问申请，已自动跳过';
      } else if (mode === 'request' && !['PROFILE_PLUS_DELEGATE_PAGE', 'LEGACY_PAGE'].includes(variant)) {
        status = 'blocked';
        reason = '不支持的主页资产类型，已阻断';
      } else if (
        mode === 'request' &&
        variant === 'LEGACY_PAGE' &&
        !rowPermissionKeys.every(k => k === 'ANALYZE' || k === 'ADVERTISE')
      ) {
        status = 'blocked';
        reason = '经典主页仅支持「广告 / 成效分析」权限，已阻断跨变体混用';
      } else {
        const overlapReason = queue.pendingReasonByKey(itemKey);
        if (overlapReason) {
          status = 'skipped';
          reason = overlapReason;
        }
      }

      rows.push(
        Object.freeze({
          itemKey,
          title,
          bmId: targetBmId,
          mode,
          profileId: canonicalProfileId,
          pageInternalId,
          dualIdVerified,
          pageName,
          variant,
          ownerBmId,
          ownerBmName,
          permissionToClaim,
          permissionKeys: Object.freeze([...rowPermissionKeys]),
          status,
          reason
        })
      );
    }

    const sendCount = rows.filter(row => row.status === 'queued').length;
    const skipCount = rows.filter(row => row.status === 'skipped').length;
    const blockCount = rows.filter(row => row.status === 'blocked').length;
    const canConfirm = Boolean(gate.ok && sendCount > 0);
    const bmName = sel.business.name || bmContext.bmName || '';

    return Object.freeze({
      ok: true,
      kind: 'bm_add_page',
      bmId: targetBmId,
      bmName,
      mode,
      modeLabel: BM_ADD_PAGE_MODE_LABELS[mode],
      permissionKeys: Object.freeze([...normalizedKeys]),
      rows: Object.freeze(rows),
      invalid: parsed.invalid,
      duplicateCount: parsed.duplicateCount + resolvedDuplicateCount,
      sendCount,
      skipCount,
      blockCount,
      canConfirm,
      gateOk: gate.ok,
      gateMessage: gate.ok ? '' : gate.message,
      nativeSettingsUrl: bmPagesNativeSettingsUrl(targetBmId),
      message: !gate.ok
        ? `增加主页写契约未就绪：${gate.message}`
        : sendCount > 0
          ? `已完成双 ID 互证（待提交 ${sendCount} 项，跳过 ${skipCount} 项，阻断 ${blockCount} 项）`
          : `暂无可提交主页（跳过 ${skipCount} 项，阻断 ${blockCount} 项）`
    });
  }

  function confirmBmAddPages(plan) {
    if (!plan?.ok || plan.kind !== 'bm_add_page' || !plan.canConfirm || !Array.isArray(plan.rows)) {
      throw new Error('当前没有可提交的 BM 增加主页批次，请重新核对');
    }
    const submittableRows = plan.rows.filter(row => row.status !== 'blocked');
    if (submittableRows.length > BM_ADD_PAGE_MAX_ITEMS) {
      const err = new Error(`单批最多仅支持处理 ${BM_ADD_PAGE_MAX_ITEMS} 个公共主页，请分批提交`);
      err.code = 'MAX_ITEMS_EXCEEDED';
      throw err;
    }
    const queuedRows = submittableRows.filter(row => row.status === 'queued');
    if (!queuedRows.length) {
      throw new Error('没有符合提交条件的已互证主页，请重新核对');
    }
    for (const row of queuedRows) {
      if (row.dualIdVerified !== true || !numericId(row.profileId) || !numericId(row.pageInternalId)) {
        const err = new Error('严禁未完成双 ID 互证的主页进入提交队列');
        err.code = 'INVALID_INPUT';
        throw err;
      }
    }

    const scope = resolveBmScope(plan.bmId);
    if (!scope.ok) {
      const err = new Error(scope.message);
      err.code = scope.code;
      throw err;
    }
    const activeCheck = checkActiveIdentityAndPlatform(scope, scope.context);
    if (!activeCheck.ok) {
      const err = new Error(activeCheck.message);
      err.code = activeCheck.code;
      throw err;
    }

    const { queue } = ensureAddPageQueue(plan.bmId);
    const batchId = queue.start(submittableRows);
    return {
      batchId,
      bmId: plan.bmId,
      bmName: plan.bmName,
      mode: plan.mode,
      sendCount: queuedRows.length
    };
  }

  function reattachPersistedQueues() {
    if (!opsQueue || !context?.mode || !numericId(context?.accountId) || sessionSignal?.aborted) return;

    const connectPrefix = `pixel.batch.v1.${context.mode}.${context.accountId}.ACCOUNT.bm_connect.`;
    const attachConnect = () => {
      if (sessionSignal?.aborted) return;
      try {
        ensureConnectQueue();
      } catch {
        // Ignore unconfigured scopes during passive queue reattachment.
      }
    };
    if (hasPersistedStorageBatch(storage, connectPrefix)) {
      attachConnect();
    } else {
      void hasPersistedAreaBatch(connectPrefix).then(found => {
        if (found) attachConnect();
      });
    }

    const knownBms = new Set();
    if (Array.isArray(context?.businesses)) {
      for (const bm of context.businesses) {
        if (numericId(bm?.id)) knownBms.add(bm.id);
      }
    }
    if (numericId(context?.bmId)) knownBms.add(context.bmId);

    for (const bmId of knownBms) {
      const bmQueueSpecs = [
        ['bm_invite', () => ensureInviteQueue(bmId)],
        ['bm_remove_member', () => ensureRemoveMemberQueue(bmId)],
        ['bm_remove_ad_account', () => ensureRemoveAdAccountQueue(bmId)],
        ['bm_add_page', () => ensureAddPageQueue(bmId)],
        ['bm_add_ad_account', () => adAccountController.ensureQueue(bmId)]
      ];
      for (const [kind, attachFn] of bmQueueSpecs) {
        const prefix = `pixel.batch.v1.${context.mode}.${context.accountId}.${bmId}.${kind}.`;
        const attach = () => {
          if (sessionSignal?.aborted) return;
          try {
            attachFn();
          } catch {
            // Ignore unconfigured scopes during passive queue reattachment.
          }
        };
        if (hasPersistedStorageBatch(storage, prefix)) {
          attach();
        } else {
          void hasPersistedAreaBatch(prefix).then(found => {
            if (found) attach();
          });
        }
      }
    }
  }

  function snapshot() {
    const filteredBusinesses = getFilteredBusinesses();
    const selectedBusinesses = getSelectedBusinesses();
    return {
      loaded: state.loaded,
      loading: state.loading,
      businesses: state.businesses,
      filteredBusinesses,
      selectedBusinesses,
      selectedIds: new Set(state.selectedIds),
      searchText: state.searchText,
      statusMessage: state.statusMessage,
      progress: state.progress ? { ...state.progress } : null
    };
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  const adAccountController = createBmAddAdAccountController({
    resolveSingleAddAssetBm,
    resolveBmScope,
    checkActiveIdentityAndPlatform,
    session,
    storage,
    locks,
    clock,
    random,
    sessionSignal,
    opsQueue,
    openVerificationDrawer
  });

  reattachPersistedQueues();

  return {
    snapshot,
    subscribe,
    updateBusinesses,
    setSearchText,
    selectBm,
    selectAllVisible,
    getFilteredBusinesses,
    getSelectedBusinesses,
    reviewBmConnect,
    confirmBmConnect,
    reviewBmInvite,
    confirmBmInvite,
    loadBmPeopleAndInvites,
    reviewBmRemoveMembers,
    confirmBmRemoveMembers,
    loadBmAdAccounts,
    reviewBmRemoveAdAccounts,
    confirmBmRemoveAdAccounts,
    reviewBmAddPages,
    confirmBmAddPages,
    reviewBmAddAdAccounts: adAccountController.review,
    confirmBmAddAdAccounts: adAccountController.confirm,
    resumeBmAddAdAccounts: adAccountController.resume,
    reattachPersistedQueues
  };
}
