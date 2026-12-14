export const ROLE_TIERS = Object.freeze([
  Object.freeze({ rank: 4, label: '管理员' }),
  Object.freeze({ rank: 3, label: '开发者' }),
  Object.freeze({ rank: 2, label: '财务或广告专员' }),
  Object.freeze({ rank: 1, label: '普通成员' })
]);

const EXACT_PHRASE_RANKS = new Map([
  ['管理员', 4],
  ['完全访问权限', 4],
  ['完全控制', 4],
  ['分享方 / 管理', 4],
  ['开发者', 3],
  ['财务或广告专员', 2],
  ['财务', 2],
  ['广告专员', 2],
  ['普通成员', 1],
  ['基本权限', 1],
  ['已授权使用', 1],
  ['待接收方确认', 1],
  ['关联可见', 1]
]);

const TOKEN_RANKS = new Map([
  ['ADMIN', 4],
  ['ADMINISTRATOR', 4],
  ['FULL_CONTROL', 4],
  ['MANAGE', 4],
  ['OWNER', 4],
  ['ADMIN_ROLE', 4],
  ['BUSINESS_ADMIN', 4],
  ['DEVELOPER', 3],
  ['DEV', 3],
  ['DEVELOPER_ROLE', 3],
  ['FINANCE_EDITOR', 2],
  ['FINANCE_ANALYST', 2],
  ['FINANCIAL_EDITOR', 2],
  ['ANALYST', 2],
  ['ADVERTISER', 2],
  ['AD_MANAGER', 2],
  ['ADS_MANAGER', 2],
  ['CAMPAIGN_MANAGER', 2],
  ['FINANCE', 2],
  ['MARKETER', 2],
  ['EMPLOYEE', 1],
  ['BASIC', 1],
  ['MEMBER', 1],
  ['PARTNER', 1],
  ['VIEWER', 1],
  ['DEFAULT', 1],
  ['READ_ONLY', 1],
  ['USER', 1]
]);

function collectRoleInputs(input, out) {
  if (input == null) return;
  if (Array.isArray(input)) {
    for (const item of input) collectRoleInputs(item, out);
    return;
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed) out.push(trimmed);
    return;
  }
  if (typeof input === 'object') {
    collectRoleInputs(input.permittedRoles, out);
    collectRoleInputs(input.permitted_roles, out);
    collectRoleInputs(input.roles, out);
    collectRoleInputs(input.role, out);
    collectRoleInputs(input.viewerRole, out);
    collectRoleInputs(input.bmRole, out);
  }
}

function rankForString(raw) {
  if (EXACT_PHRASE_RANKS.has(raw)) {
    return EXACT_PHRASE_RANKS.get(raw);
  }
  let best = 0;
  const parts = raw.split(/[,、;|/\s]+/).filter(Boolean);
  for (const part of parts) {
    if (EXACT_PHRASE_RANKS.has(part)) {
      best = Math.max(best, EXACT_PHRASE_RANKS.get(part));
      continue;
    }
    const upper = part.toUpperCase();
    if (TOKEN_RANKS.has(upper)) {
      best = Math.max(best, TOKEN_RANKS.get(upper));
    }
  }
  return best;
}

/**
 * Fold raw BM or pixel role arrays/fields by priority into a single highest-tier Chinese label:
 * 管理员 > 开发者 > 财务或广告专员 > 普通成员.
 */
export function resolveHighestAccountRole(input, fallback = '—') {
  const candidates = [];
  collectRoleInputs(input, candidates);
  let bestRank = 0;
  for (const raw of candidates) {
    const rank = rankForString(raw);
    if (rank > bestRank) bestRank = rank;
    if (bestRank === 4) break;
  }
  if (bestRank === 0) return fallback;
  return ROLE_TIERS.find(tier => tier.rank === bestRank)?.label ?? fallback;
}

/**
 * Normalize BM verification status to pure Chinese text ('已认证' | '未认证').
 */
export function formatBmVerificationStatus(input) {
  const raw = typeof input === 'object' && input !== null
    ? (input.verificationStatus ?? input.verification_status ?? input.verified ?? input.isVerified)
    : input;
  if (raw === true) return '已认证';
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'verified') {
    return '已认证';
  }
  return '未认证';
}
