// Sanitized synthetic fixtures for BM Management V2 workbench (zero real credentials or IDs).
const NUMERIC_ID_RE = /^\d+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PASSTHROUGH_KEYS = ['chosen_account_type', 'invite_join_id', 'biz_login_source', 'join_id'];

const memoryStore = new Map();
let bmFixtureResetGen = 0;

function readStore(key) {
  try {
    const raw = globalThis.localStorage?.getItem(key) ?? memoryStore.get(key) ?? null;
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeStore(key, value) {
  const serialized = JSON.stringify(value);
  memoryStore.set(key, serialized);
  try {
    globalThis.localStorage?.setItem(key, serialized);
  } catch {
    // Ignore storage quota or sandbox restrictions; memoryStore keeps state in-session.
  }
}

export function resetBmFixtureState() {
  bmFixtureResetGen += 1;
  memoryStore.clear();
  try {
    const ls = globalThis.localStorage;
    if (!ls || typeof ls.length !== 'number' || typeof ls.key !== 'function') return;
    const keys = [];
    for (let i = 0; i < ls.length; i += 1) {
      const k = ls.key(i);
      if (typeof k === 'string' && k.startsWith('bm.fixture.v1.')) keys.push(k);
    }
    for (const k of keys) ls.removeItem(k);
  } catch {
    // Ignore cleanup errors when localStorage is unavailable.
  }
}

const joinedKey = accountId => `bm.fixture.v1.joined.${accountId}`;
const invitesKey = bmId => `bm.fixture.v1.invites.${bmId}`;
const removedMembersKey = bmId => `bm.fixture.v1.removed-members.${bmId}`;
const cancelledInvitesKey = bmId => `bm.fixture.v1.cancelled-invites.${bmId}`;
const removedAdAccountsKey = bmId => `bm.fixture.v1.removed-ad-accounts.${bmId}`;
const addedAdAccountsKey = bmId => `bm.fixture.v1.added-ad-accounts.${bmId}`;
const claimedPagesKey = bmId => `bm.fixture.v1.claimed-pages.${bmId}`;
const pageAccessKey = bmId => `bm.fixture.v1.page-access.${bmId}`;
const pageFaultOnceKey = bmId => `bm.fixture.v1.page-fault-once.${bmId}`;

export const SAMPLE_BM_BUSINESSES_BY_ACCOUNT = Object.freeze({
  '10001': Object.freeze([
    Object.freeze({
      id: '20001',
      name: '星河工作室',
      verificationStatus: 'verified',
      sharingEligibilityStatus: 'eligible',
      permittedRoles: ['ADMIN']
    }),
    Object.freeze({
      id: '20003',
      name: '晨光数字营销',
      verificationStatus: 'verified',
      sharingEligibilityStatus: 'eligible',
      permittedRoles: ['ADMIN']
    }),
    Object.freeze({
      id: '20004',
      name: '极光出海投放',
      verificationStatus: 'not_verified',
      sharingEligibilityStatus: 'eligible',
      permittedRoles: ['EMPLOYEE']
    })
  ]),
  '10002': Object.freeze([
    Object.freeze({
      id: '20002',
      name: '远山传媒',
      verificationStatus: 'verified',
      sharingEligibilityStatus: 'eligible',
      permittedRoles: ['ADMIN']
    }),
    Object.freeze({
      id: '20004',
      name: '极光出海投放',
      verificationStatus: 'not_verified',
      sharingEligibilityStatus: 'eligible',
      permittedRoles: ['ADMIN']
    })
  ])
});

export const SAMPLE_BM_INVITATIONS = Object.freeze({
  bm_inv_valid_01: Object.freeze({
    invitedUserId: '10001',
    businessId: '20010',
    businessName: '云海合作 BM',
    status: 'PENDING'
  }),
  bm_inv_valid_02: Object.freeze({
    invitedUserId: '10001',
    businessId: '20011',
    businessName: '启明出海 BM',
    status: 'PENDING'
  }),
  bm_inv_valid_b_01: Object.freeze({
    invitedUserId: '10002',
    businessId: '20012',
    businessName: '南风矩阵 BM',
    status: 'PENDING'
  }),
  bm_inv_already_member: Object.freeze({
    invitedUserId: '10001',
    businessId: '20001',
    businessName: '星河工作室',
    status: 'ALREADY_MEMBER'
  }),
  bm_inv_expired: Object.freeze({
    invitedUserId: '10001',
    businessId: '20014',
    businessName: '已过期协作 BM',
    status: 'EXPIRED'
  }),
  bm_inv_mismatch: Object.freeze({
    invitedUserId: '19999',
    businessId: '20015',
    businessName: '外部受邀 BM',
    status: 'PENDING'
  }),
  bm_inv_unknown: Object.freeze({
    invitedUserId: '10001',
    businessId: '20013',
    businessName: '待核验合作 BM',
    status: 'PENDING'
  }),
  bm_inv_2136001: Object.freeze({
    fault: {
      ok: false,
      code: 'SECURITY_CHALLENGE',
      message: '触发 Meta 安全验证（2136001），请前往原生页面完成验证后恢复'
    }
  }),
  bm_inv_ratelimit: Object.freeze({
    fault: {
      ok: false,
      code: 'RATE_LIMITED',
      message: '触发平台限流，请稍后重试',
      retryOffsetMs: 60000
    }
  }),
  bm_inv_switched: Object.freeze({
    fault: {
      ok: false,
      code: 'IDENTITY_UNVERIFIED',
      message: '当前登录账号已切换，请重新核验'
    }
  })
});

export const SAMPLE_BM_PEOPLE_BY_BM = Object.freeze({
  '20001': Object.freeze([
    Object.freeze({
      typename: 'BusinessUser',
      kind: 'member',
      id: '70001',
      businessUserID: '10001',
      userId: '10001',
      isSelf: true,
      name: '测试账号 A',
      email: 'operator-a@fixture.test',
      invitedEmail: '',
      pendingEmail: '',
      actionsEmail: 'operator-a@fixture.test',
      role: 'ADMIN',
      roleRequestStatus: null,
      roleSummary: '完全访问权限',
      permittedBusinessAccountTasks: ['926381'],
      canViewerRemoveResult: false,
      isLastMv4bKeyAdmin: true,
      isInvitationCancellable: false,
      cursor: 'cur_70001'
    }),
    Object.freeze({
      typename: 'BusinessUser',
      kind: 'member',
      id: '70002',
      businessUserID: '70002',
      userId: '70002',
      isSelf: false,
      name: '普通运营成员',
      email: 'member-emp@fixture.test',
      invitedEmail: '',
      pendingEmail: '',
      actionsEmail: 'member-emp@fixture.test',
      role: 'EMPLOYEE',
      roleRequestStatus: null,
      roleSummary: '基本权限',
      permittedBusinessAccountTasks: ['388517'],
      canViewerRemoveResult: true,
      isLastMv4bKeyAdmin: false,
      isInvitationCancellable: false,
      cursor: 'cur_70002'
    }),
    Object.freeze({
      typename: 'BusinessUser',
      kind: 'member',
      id: '70003',
      businessUserID: '70003',
      userId: '70003',
      isSelf: false,
      name: '协作管理员',
      email: 'member-admin@fixture.test',
      invitedEmail: '',
      pendingEmail: '',
      actionsEmail: 'member-admin@fixture.test',
      role: 'ADMIN',
      roleRequestStatus: null,
      roleSummary: '完全访问权限',
      permittedBusinessAccountTasks: ['926381'],
      canViewerRemoveResult: true,
      isLastMv4bKeyAdmin: false,
      isInvitationCancellable: false,
      cursor: 'cur_70003'
    }),
    Object.freeze({
      typename: 'BusinessRoleRequest',
      kind: 'invite',
      id: '70004',
      businessUserID: '',
      userId: '',
      isSelf: false,
      name: '',
      email: 'pending-invite@fixture.test',
      invitedEmail: 'pending-invite@fixture.test',
      pendingEmail: 'pending-invite@fixture.test',
      actionsEmail: '',
      role: 'EMPLOYEE',
      roleRequestStatus: 'PENDING',
      roleSummary: '基本权限',
      permittedBusinessAccountTasks: ['388517'],
      canViewerRemoveResult: true,
      isLastMv4bKeyAdmin: false,
      isInvitationCancellable: true,
      cursor: 'cur_70004'
    })
  ]),
  '20002': Object.freeze([
    Object.freeze({
      typename: 'BusinessUser',
      kind: 'member',
      id: '70101',
      businessUserID: '10002',
      userId: '10002',
      isSelf: true,
      name: '测试账号 B',
      email: 'operator-b@fixture.test',
      invitedEmail: '',
      pendingEmail: '',
      actionsEmail: 'operator-b@fixture.test',
      role: 'ADMIN',
      roleRequestStatus: null,
      roleSummary: '完全访问权限',
      permittedBusinessAccountTasks: ['926381'],
      canViewerRemoveResult: false,
      isLastMv4bKeyAdmin: true,
      isInvitationCancellable: false,
      cursor: 'cur_70101'
    }),
    Object.freeze({
      typename: 'BusinessUser',
      kind: 'member',
      id: '70102',
      businessUserID: '70102',
      userId: '70102',
      isSelf: false,
      name: '远山投流成员',
      email: 'member-b@fixture.test',
      invitedEmail: '',
      pendingEmail: '',
      actionsEmail: 'member-b@fixture.test',
      role: 'EMPLOYEE',
      roleRequestStatus: null,
      roleSummary: '基本权限',
      permittedBusinessAccountTasks: ['388517'],
      canViewerRemoveResult: true,
      isLastMv4bKeyAdmin: false,
      isInvitationCancellable: false,
      cursor: 'cur_70102'
    }),
    Object.freeze({
      typename: 'BusinessRoleRequest',
      kind: 'invite',
      id: '70103',
      businessUserID: '',
      userId: '',
      isSelf: false,
      name: '',
      email: 'pending-b@fixture.test',
      invitedEmail: 'pending-b@fixture.test',
      pendingEmail: 'pending-b@fixture.test',
      actionsEmail: '',
      role: 'EMPLOYEE',
      roleRequestStatus: 'PENDING',
      roleSummary: '基本权限',
      permittedBusinessAccountTasks: ['388517'],
      canViewerRemoveResult: true,
      isLastMv4bKeyAdmin: false,
      isInvitationCancellable: true,
      cursor: 'cur_70103'
    })
  ]),
  '20003': Object.freeze([
    Object.freeze({
      typename: 'BusinessUser',
      kind: 'member',
      id: '70201',
      businessUserID: '10001',
      userId: '10001',
      isSelf: true,
      name: '测试账号 A',
      email: 'operator-a@fixture.test',
      invitedEmail: '',
      pendingEmail: '',
      actionsEmail: 'operator-a@fixture.test',
      role: 'ADMIN',
      roleRequestStatus: null,
      roleSummary: '完全访问权限',
      permittedBusinessAccountTasks: ['926381'],
      canViewerRemoveResult: false,
      isLastMv4bKeyAdmin: true,
      isInvitationCancellable: false,
      cursor: 'cur_70201'
    }),
    Object.freeze({
      typename: 'BusinessUser',
      kind: 'member',
      id: '70202',
      businessUserID: '70202',
      userId: '70202',
      isSelf: false,
      name: '晨光运营',
      email: 'team-c@fixture.test',
      invitedEmail: '',
      pendingEmail: '',
      actionsEmail: 'team-c@fixture.test',
      role: 'EMPLOYEE',
      roleRequestStatus: null,
      roleSummary: '基本权限',
      permittedBusinessAccountTasks: ['388517'],
      canViewerRemoveResult: true,
      isLastMv4bKeyAdmin: false,
      isInvitationCancellable: false,
      cursor: 'cur_70202'
    })
  ])
});

export const SAMPLE_BM_AD_ACCOUNTS_BY_BM = Object.freeze({
  '20001': Object.freeze({
    owned: Object.freeze([
      Object.freeze({ businessId: '41001', adAccountId: '41001', name: '星河自有主户', accountStatus: 1, disableReason: 0, ownership: 'owned', assetType: 'adAccount' })
    ]),
    client: Object.freeze([
      Object.freeze({ businessId: '41002', adAccountId: '41002', name: '代理共享账户 A', accountStatus: 1, disableReason: 0, ownership: 'client', assetType: 'adAccount' }),
      Object.freeze({ businessId: '41003', adAccountId: '41003', name: '合作投放账户 B', accountStatus: 1, disableReason: 0, ownership: 'client', assetType: 'adAccount' })
    ])
  }),
  '20002': Object.freeze({
    owned: Object.freeze([
      Object.freeze({ businessId: '42001', adAccountId: '42001', name: '远山自有主户', accountStatus: 1, disableReason: 0, ownership: 'owned', assetType: 'adAccount' })
    ]),
    client: Object.freeze([
      Object.freeze({ businessId: '42002', adAccountId: '42002', name: '远山共享账户', accountStatus: 1, disableReason: 0, ownership: 'client', assetType: 'adAccount' })
    ])
  })
});

export const SAMPLE_BM_PAGES = Object.freeze({
  '61500002001': Object.freeze({
    profileId: '61500002001',
    pageInternalId: '32001',
    name: '星辰严选旗舰主页',
    url: 'https://www.facebook.com/profile.php?id=61500002001',
    variant: 'PROFILE_PLUS_DELEGATE_PAGE',
    ownerBusiness: null,
    permissionToClaim: 'APPROVED',
    isUnowned: true,
    isMixedPermission: false,
    requestOutcome: 'approved'
  }),
  '61500002002': Object.freeze({
    profileId: '61500002002',
    pageInternalId: '32002',
    name: '海风出海品牌页',
    url: 'https://www.facebook.com/profile.php?id=61500002002',
    variant: 'PROFILE_PLUS_DELEGATE_PAGE',
    ownerBusiness: Object.freeze({ id: '29002', name: '海风原主 BM' }),
    permissionToClaim: 'NOT_PERMITTED',
    isUnowned: false,
    isMixedPermission: false,
    requestOutcome: 'approved'
  }),
  '61500002003': Object.freeze({
    profileId: '61500002003',
    pageInternalId: '32003',
    name: '极光合作待审主页',
    url: 'https://www.facebook.com/profile.php?id=61500002003',
    variant: 'PROFILE_PLUS_DELEGATE_PAGE',
    ownerBusiness: Object.freeze({ id: '29003', name: '极光原主 BM' }),
    permissionToClaim: 'NOT_PERMITTED',
    isUnowned: false,
    isMixedPermission: false,
    requestOutcome: 'pending_approval'
  }),
  '61500002004': Object.freeze({
    profileId: '61500002004',
    pageInternalId: '32004',
    name: '星河已归属主页',
    url: 'https://www.facebook.com/profile.php?id=61500002004',
    variant: 'PROFILE_PLUS_DELEGATE_PAGE',
    ownerBusiness: Object.freeze({ id: '20001', name: '星河工作室' }),
    permissionToClaim: 'ALREADY_OWNED',
    isUnowned: false,
    isMixedPermission: false,
    requestOutcome: 'approved'
  }),
  '61500002999': Object.freeze({
    profileId: '61500002999',
    pageInternalId: null,
    name: '双 ID 错配异常主页',
    url: 'https://www.facebook.com/profile.php?id=61500002999',
    variant: 'PROFILE_PLUS_DELEGATE_PAGE',
    ownerBusiness: null,
    permissionToClaim: 'NOT_PERMITTED',
    isUnowned: true,
    isMixedPermission: false,
    resolveFailure: Object.freeze({
      code: 'READ_FAILED',
      message: '主页双 ID 解析失败 · Profile ID 与内部 Page ID 无法完成五项互证'
    })
  }),
  '61500002005': Object.freeze({
    profileId: '61500002005',
    pageInternalId: '32005',
    name: '安全验证测试主页',
    url: 'https://www.facebook.com/profile.php?id=61500002005',
    variant: 'PROFILE_PLUS_DELEGATE_PAGE',
    ownerBusiness: null,
    permissionToClaim: 'APPROVED',
    isUnowned: true,
    isMixedPermission: false,
    firstWriteFault: 'SECURITY_CHALLENGE',
    requestOutcome: 'approved'
  }),
  '61500002006': Object.freeze({
    profileId: '61500002006',
    pageInternalId: '32006',
    name: '未知回执回查主页',
    url: 'https://www.facebook.com/profile.php?id=61500002006',
    variant: 'PROFILE_PLUS_DELEGATE_PAGE',
    ownerBusiness: null,
    permissionToClaim: 'APPROVED',
    isUnowned: true,
    isMixedPermission: false,
    firstWriteFault: 'RESULT_UNKNOWN',
    requestOutcome: 'approved'
  }),
  '61500002007': Object.freeze({
    profileId: '61500002007',
    pageInternalId: '32007',
    name: '经典版型公共主页',
    url: 'https://www.facebook.com/profile.php?id=61500002007',
    variant: 'LEGACY_PAGE',
    ownerBusiness: Object.freeze({ id: '29007', name: '传统资产原主 BM' }),
    permissionToClaim: 'NOT_PERMITTED',
    isUnowned: false,
    isMixedPermission: false,
    requestOutcome: 'approved'
  }),
  '61500002008': Object.freeze({
    profileId: '61500002008',
    pageInternalId: '32008',
    name: '邮箱验证码认领测试主页',
    url: 'https://www.facebook.com/profile.php?id=61500002008',
    variant: 'PROFILE_PLUS_DELEGATE_PAGE',
    ownerBusiness: null,
    permissionToClaim: 'APPROVED',
    isUnowned: true,
    isMixedPermission: false,
    twoStepScenario: 'email-only',
    requestOutcome: 'approved'
  })
});

const FIXTURE_PAGE_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'business.facebook.com'
]);

const FIXTURE_PAGE_TASK_CATALOGS = Object.freeze({
  PROFILE_PLUS_DELEGATE_PAGE: Object.freeze({
    PROFILE_PLUS_FULL_CONTROL: '290727579301631',
    PROFILE_PLUS_MANAGE: '2565488997052663',
    PROFILE_PLUS_FACEBOOK_ACCESS: '461340961883703',
    PROFILE_PLUS_CREATE_CONTENT: '556750461849806',
    PROFILE_PLUS_MODERATE: '275298030109664',
    PROFILE_PLUS_MESSAGING: '696659004201852',
    PROFILE_PLUS_ADVERTISE: '270956550540539',
    PROFILE_PLUS_ANALYZE: '794616964377599',
    PROFILE_PLUS_REVENUE: '997951390947110',
    PROFILE_PLUS_CREATIVE_MANAGEMENT: '1370797498202499',
    PROFILE_PLUS_CREATOR_MANAGEMENT: '967977242754531'
  }),
  LEGACY_PAGE: Object.freeze({
    ADVERTISE: '2012064802375865',
    ANALYZE: '1664540536918255'
  })
});

function extractFixturePageProfileId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (NUMERIC_ID_RE.test(trimmed)) return trimmed;
  if (!trimmed.startsWith('https://')) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || !FIXTURE_PAGE_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    if (parsed.pathname === '/profile.php') {
      const ids = parsed.searchParams.getAll('id');
      return ids.length === 1 && NUMERIC_ID_RE.test(ids[0]) ? ids[0] : null;
    }
    const match = /^\/(\d+)\/?$/.exec(parsed.pathname);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function lookupFixtureBmName(bmId) {
  for (const list of Object.values(SAMPLE_BM_BUSINESSES_BY_ACCOUNT)) {
    const hit = list.find(bm => bm.id === bmId);
    if (hit) return hit.name;
  }
  return `BM ${bmId}`;
}

function resolveFixturePageTaskIds(variant, permissionKeys) {
  const catalog = FIXTURE_PAGE_TASK_CATALOGS[variant];
  if (!catalog) {
    return { ok: false, message: '不支持的主页资产类型变体，已阻断申请' };
  }
  const keys = permissionKeys === undefined ? ['ANALYZE', 'ADVERTISE'] : permissionKeys;
  if (!Array.isArray(keys) || keys.length === 0) {
    return { ok: false, message: '请提供有效的主页权限列表' };
  }
  const taskIds = [];
  const seen = new Set();
  for (const rawKey of keys) {
    const norm = typeof rawKey === 'string' ? rawKey.trim().toUpperCase() : '';
    if (!norm) return { ok: false, message: '包含无效的主页权限键，已阻断申请' };
    let canonical = null;
    if (Object.hasOwn(catalog, norm)) canonical = norm;
    else if (variant === 'PROFILE_PLUS_DELEGATE_PAGE' && !norm.startsWith('PROFILE_PLUS_') && Object.hasOwn(catalog, `PROFILE_PLUS_${norm}`)) {
      canonical = `PROFILE_PLUS_${norm}`;
    } else {
      return { ok: false, message: '包含当前主页变体不支持的权限项，已阻断跨变体混用' };
    }
    const taskId = catalog[canonical];
    if (!seen.has(taskId)) {
      seen.add(taskId);
      taskIds.push(taskId);
    }
    if (canonical === 'PROFILE_PLUS_ADVERTISE') {
      const analyzeId = catalog.PROFILE_PLUS_ANALYZE;
      if (!seen.has(analyzeId)) {
        seen.add(analyzeId);
        taskIds.push(analyzeId);
      }
    }
  }
  return { ok: true, taskIds };
}

function checkFixtureAccount(context) {
  if (context?.mode !== 'fixture' || !Object.hasOwn(SAMPLE_BM_BUSINESSES_BY_ACCOUNT, context?.accountId)) {
    return { ok: false, code: 'SCOPE_DENIED', message: '当前测试身份上下文无效' };
  }
  return null;
}

function buildPassthrough(input = {}) {
  const out = {};
  for (const key of PASSTHROUGH_KEYS) {
    if (typeof input[key] === 'string' && input[key].trim()) {
      out[key] = input[key].trim();
    }
  }
  return out;
}

function resolveFault(fault) {
  if (!fault) return null;
  if (Number.isFinite(fault.retryOffsetMs)) {
    return {
      ok: false,
      code: fault.code,
      message: fault.message,
      retryAt: Date.now() + fault.retryOffsetMs
    };
  }
  return { ok: false, code: fault.code, message: fault.message };
}

export const fixtureHandlers = {
  listBusinesses(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    if (input?.bmIds !== undefined) {
      if (!Array.isArray(input.bmIds) || !input.bmIds.every(id => typeof id === 'string' && NUMERIC_ID_RE.test(id))) {
        return { ok: false, code: 'INVALID_INPUT', message: 'BM ID 过滤列表无效' };
      }
    }

    const base = SAMPLE_BM_BUSINESSES_BY_ACCOUNT[context.accountId] ?? [];
    const joined = readStore(joinedKey(context.accountId)) ?? [];
    const merged = [];
    const seen = new Set();
    for (const item of [...base, ...joined]) {
      if (!item?.id || seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(structuredClone(item));
    }

    const filterSet = input?.bmIds ? new Set(input.bmIds) : null;
    const items = filterSet ? merged.filter(bm => filterSet.has(bm.id)) : merged;

    return {
      items,
      totalBeforeFilter: merged.length,
      page_info: { has_next_page: false, end_cursor: 'terminal' },
      complete: true
    };
  },

  readSelfBusinessUsers(_input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const byBmId = {};
    for (const [bmId, people] of Object.entries(SAMPLE_BM_PEOPLE_BY_BM)) {
      const selfRow = (people ?? []).find(
        row =>
          row?.kind === 'member' &&
          (row.userId === context.accountId || row.businessUserID === context.accountId)
      );
      if (!selfRow) continue;
      const businessUserId = String(selfRow.id || selfRow.businessUserID || '').trim();
      if (!businessUserId) continue;
      byBmId[bmId] = {
        businessUserId,
        bmId,
        email: selfRow.email || '',
        name: selfRow.name || ''
      };
    }

    return {
      byBmId,
      count: Object.keys(byBmId).length,
      complete: true
    };
  },

  readBmInvitation(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const token = typeof input?.token === 'string' ? input.token.trim() : '';
    if (!token) return { ok: false, code: 'INVALID_INPUT', message: '缺少有效的 BM 邀请 token' };

    const sample = SAMPLE_BM_INVITATIONS[token];
    if (!sample) {
      return {
        identityMatched: true,
        accountId: context.accountId,
        invitedUserId: context.accountId,
        businessId: '20010',
        businessName: '云海合作 BM',
        status: 'PENDING',
        passthrough: buildPassthrough(input)
      };
    }

    if (sample.fault) return resolveFault(sample.fault);

    if (sample.invitedUserId && sample.invitedUserId !== context.accountId) {
      return {
        ok: false,
        code: 'IDENTITY_MISMATCH',
        message: '当前登录账号与邀请链接的受邀身份不一致，已阻断接受'
      };
    }

    return {
      identityMatched: true,
      accountId: context.accountId,
      invitedUserId: sample.invitedUserId || context.accountId,
      businessId: sample.businessId,
      businessName: sample.businessName,
      status: sample.status,
      passthrough: buildPassthrough(input)
    };
  },

  acceptBmInvitation(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const token = typeof input?.token === 'string' ? input.token.trim() : '';
    if (!token) return { ok: false, code: 'INVALID_INPUT', message: '缺少有效的 BM 邀请 token' };

    const sample = SAMPLE_BM_INVITATIONS[token];
    if (sample?.fault) return resolveFault(sample.fault);
    if (token === 'bm_inv_unknown') {
      return { ok: false, code: 'RESULT_UNKNOWN', message: '接受 BM 邀请回执不明确，结果待核验' };
    }
    if (sample?.status === 'EXPIRED') {
      return { ok: false, code: 'INVITE_INVALID', message: '邀请链接已过期、失效或已被接受' };
    }
    if (sample?.status === 'ALREADY_MEMBER') {
      return {
        outcome: 'already_member',
        acknowledged: true,
        businessId: sample.businessId
      };
    }

    const businessId = sample?.businessId || '20010';
    const businessName = sample?.businessName || '云海合作 BM';
    const joined = readStore(joinedKey(context.accountId)) ?? [];
    if (!joined.some(bm => bm.id === businessId)) {
      joined.push({
        id: businessId,
        name: businessName,
        verificationStatus: 'verified',
        sharingEligibilityStatus: 'eligible',
        permittedRoles: ['EMPLOYEE']
      });
      writeStore(joinedKey(context.accountId), joined);
    }

    return {
      outcome: 'accepted',
      acknowledged: true,
      businessId
    };
  },

  listBmPeopleAndInvites(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const bmId = input?.bmId ?? context?.bmId;
    if (typeof bmId !== 'string' || !NUMERIC_ID_RE.test(bmId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '业务编号无效' };
    }

    const base = SAMPLE_BM_PEOPLE_BY_BM[bmId] ?? [];
    const removedMembers = new Set(readStore(removedMembersKey(bmId)) ?? []);
    const cancelledInvites = new Set(readStore(cancelledInvitesKey(bmId)) ?? []);
    const addedInvites = readStore(invitesKey(bmId)) ?? [];

    const items = [];
    for (const row of base) {
      if (row.kind === 'member' && (removedMembers.has(row.id) || removedMembers.has(row.businessUserID))) continue;
      if (row.kind === 'invite' && cancelledInvites.has(row.id)) continue;
      items.push(structuredClone(row));
    }
    for (const inv of addedInvites) {
      if (cancelledInvites.has(inv.id)) continue;
      items.push(structuredClone(inv));
    }

    return {
      bmId,
      items,
      page_info: { has_next_page: false, end_cursor: 'terminal' },
      complete: true
    };
  },

  inviteBmMember(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const bmId = input?.bmId ?? context?.bmId;
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    const role = input?.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE';
    if (typeof bmId !== 'string' || !NUMERIC_ID_RE.test(bmId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '业务编号无效' };
    }
    if (!EMAIL_RE.test(email)) {
      return { ok: false, code: 'INVALID_INPUT', message: '请输入有效的成员邮箱' };
    }
    if (input?.role !== undefined && !['EMPLOYEE', 'ADMIN'].includes(input.role)) {
      return { ok: false, code: 'INVALID_INPUT', message: '不支持的成员权限角色' };
    }

    if (email === 'reauth-2136001@fixture.test') {
      return { ok: false, code: 'SECURITY_CHALLENGE', message: '触发 Meta 安全验证（2136001），请前往原生页面完成验证后恢复' };
    }
    if (email === 'ratelimit@fixture.test') {
      return { ok: false, code: 'RATE_LIMITED', message: '触发平台限流，请稍后重试', retryAt: Date.now() + 60000 };
    }
    if (email === 'unknown-receipt@fixture.test') {
      return { ok: false, code: 'RESULT_UNKNOWN', message: '邀请成员回执不明确，结果待核验' };
    }
    if (email === 'switched-account@fixture.test') {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '当前登录账号已切换，请重新核验' };
    }

    const existing = readStore(invitesKey(bmId)) ?? [];
    const inviteId = `79${String(existing.length + 1).padStart(3, '0')}`;
    if (!existing.some(row => row.email.toLowerCase() === email)) {
      existing.push({
        typename: 'BusinessRoleRequest',
        kind: 'invite',
        id: inviteId,
        businessUserID: '',
        userId: '',
        isSelf: false,
        name: '',
        email,
        invitedEmail: email,
        pendingEmail: email,
        actionsEmail: '',
        role,
        roleRequestStatus: 'PENDING',
        roleSummary: role === 'ADMIN' ? '完全访问权限' : '基本权限',
        permittedBusinessAccountTasks: [role === 'ADMIN' ? '926381' : '388517'],
        canViewerRemoveResult: true,
        isLastMv4bKeyAdmin: false,
        isInvitationCancellable: true,
        cursor: `cur_${inviteId}`
      });
      writeStore(invitesKey(bmId), existing);
    }

    return {
      bmId,
      role,
      inviteId,
      acknowledged: true
    };
  },

  removeBmMember(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const bmId = input?.bmId ?? context?.bmId;
    const memberId = String(input?.businessUserId || input?.memberId || input?.id || '').trim();
    if (typeof bmId !== 'string' || !NUMERIC_ID_RE.test(bmId) || !memberId) {
      return { ok: false, code: 'INVALID_INPUT', message: '成员或 BM 编号无效' };
    }
    if (memberId === context.accountId || input?.userId === context.accountId) {
      return { ok: false, code: 'SELF_REMOVAL_BLOCKED', message: '禁止移除当前登录账号自身' };
    }

    const removed = readStore(removedMembersKey(bmId)) ?? [];
    if (!removed.includes(memberId)) {
      removed.push(memberId);
      writeStore(removedMembersKey(bmId), removed);
    }
    return { bmId, memberId, removed: true };
  },

  cancelBmInvite(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const bmId = input?.bmId ?? context?.bmId;
    const inviteId = String(input?.inviteId || input?.id || '').trim();
    if (typeof bmId !== 'string' || !NUMERIC_ID_RE.test(bmId) || !inviteId) {
      return { ok: false, code: 'INVALID_INPUT', message: '邀请或 BM 编号无效' };
    }

    const cancelled = readStore(cancelledInvitesKey(bmId)) ?? [];
    if (!cancelled.includes(inviteId)) {
      cancelled.push(inviteId);
      writeStore(cancelledInvitesKey(bmId), cancelled);
    }
    return { bmId, inviteId, cancelled: true };
  },

  listBmAdAccounts(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const bmId = input?.bmId ?? context?.bmId;
    if (typeof bmId !== 'string' || !NUMERIC_ID_RE.test(bmId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '业务编号无效' };
    }

    const sample = SAMPLE_BM_AD_ACCOUNTS_BY_BM[bmId] ?? { owned: [], client: [] };
    const removed = new Set(readStore(removedAdAccountsKey(bmId)) ?? []);
    const added = readStore(addedAdAccountsKey(bmId)) ?? { owned: [], client: [] };
    const owned = structuredClone([...sample.owned, ...(added.owned ?? [])]);
    const client = structuredClone([...sample.client, ...(added.client ?? [])]).filter(row => !removed.has(row.adAccountId));

    return {
      bmId,
      items: [...owned, ...client],
      owned,
      client,
      page_info: { has_next_page: false, end_cursor: 'terminal' },
      complete: true
    };
  },

  removeBmAdAccount(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const bmId = input?.bmId ?? context?.bmId;
    const adAccountId = String(input?.adAccountId || '').trim();
    if (typeof bmId !== 'string' || !NUMERIC_ID_RE.test(bmId) || !NUMERIC_ID_RE.test(adAccountId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '广告账户或 BM 编号无效' };
    }

    const sample = SAMPLE_BM_AD_ACCOUNTS_BY_BM[bmId];
    const isOwned = input?.ownership === 'owned' || Boolean(sample?.owned?.some(row => row.adAccountId === adAccountId));
    if (isOwned) {
      return { ok: false, code: 'OWNED_ASSET_PROTECTED', message: '本 BM 自有广告账户不可移出' };
    }

    const removed = readStore(removedAdAccountsKey(bmId)) ?? [];
    if (!removed.includes(adAccountId)) {
      removed.push(adAccountId);
      writeStore(removedAdAccountsKey(bmId), removed);
    }
    return { bmId, adAccountId, removed: true };
  },

  requestBmAdAccountAccess(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const bmId = input?.bmId ?? context?.bmId;
    const adAccountId = String(input?.adAccountId || '').trim().replace(/^act_/i, '');
    const accessLevel = String(input?.accessLevel || 'full').trim();
    if (typeof bmId !== 'string' || !NUMERIC_ID_RE.test(bmId) || !NUMERIC_ID_RE.test(adAccountId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '广告账户或 BM 编号无效' };
    }

    const added = readStore(addedAdAccountsKey(bmId)) ?? { owned: [], client: [] };
    if (!added.client.some(row => row.adAccountId === adAccountId)) {
      added.client.push({
        adAccountId,
        name: `共享广告账户 ${adAccountId}`,
        ownership: 'client',
        accountStatus: 1,
        accessLevel
      });
      writeStore(addedAdAccountsKey(bmId), added);
    }
    return { bmId, adAccountId, mode: 'request', accessLevel, outcome: 'requested', acknowledged: true };
  },

  claimBmAdAccount(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const bmId = input?.bmId ?? context?.bmId;
    const adAccountId = String(input?.adAccountId || '').trim().replace(/^act_/i, '');
    if (typeof bmId !== 'string' || !NUMERIC_ID_RE.test(bmId) || !NUMERIC_ID_RE.test(adAccountId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '广告账户或 BM 编号无效' };
    }

    const added = readStore(addedAdAccountsKey(bmId)) ?? { owned: [], client: [] };
    if (!added.owned.some(row => row.adAccountId === adAccountId)) {
      added.owned.push({
        adAccountId,
        name: `自有广告账户 ${adAccountId}`,
        ownership: 'owned',
        accountStatus: 1
      });
      writeStore(addedAdAccountsKey(bmId), added);
    }
    return { bmId, adAccountId, mode: 'claim', ownership: 'owned', outcome: 'claimed', acknowledged: true };
  },

  resolveBmPage(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const bmId = input?.bmId ?? context?.bmId;
    if (typeof bmId !== 'string' || !NUMERIC_ID_RE.test(bmId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '业务编号无效' };
    }

    const isReadback = input?.readback === true;
    const inputProfileId = typeof input?.profileId === 'string' ? input.profileId.trim() : '';
    const inputInternalId = typeof input?.pageInternalId === 'string' ? input.pageInternalId.trim() : '';

    if (isReadback) {
      if (!NUMERIC_ID_RE.test(inputProfileId) || !NUMERIC_ID_RE.test(inputInternalId)) {
        return { ok: false, code: 'INVALID_INPUT', message: '写后回查缺少有效的 profileId 或 pageInternalId' };
      }
      const sample = SAMPLE_BM_PAGES[inputProfileId];
      if (!sample || sample.resolveFailure || sample.pageInternalId !== inputInternalId) {
        return { ok: false, code: 'READ_FAILED', message: '写后回查双 ID 五项互证失败' };
      }
      const claimed = new Set(readStore(claimedPagesKey(bmId)) ?? []);
      const accessMap = readStore(pageAccessKey(bmId)) ?? {};
      const ownerBusiness = claimed.has(sample.profileId)
        ? { id: bmId, name: lookupFixtureBmName(bmId) }
        : (sample.ownerBusiness ? { ...sample.ownerBusiness } : null);
      const accessRecord = accessMap[sample.profileId] ?? null;

      return {
        accountId: context.accountId,
        bmId,
        assetType: 'page',
        profileId: sample.profileId,
        pageInternalId: sample.pageInternalId,
        dualIdVerified: true,
        readback: true,
        name: sample.name,
        url: sample.url,
        ownerBusiness,
        permissionToClaim: ownerBusiness?.id === bmId ? 'ALREADY_OWNED' : sample.permissionToClaim,
        businessObjectAssetTypeVariant: sample.variant,
        variant: sample.variant,
        isMixedPermission: sample.isMixedPermission,
        isUnowned: ownerBusiness === null,
        accessStatus: accessRecord?.status ?? null,
        hasTargetBmAccess: ownerBusiness?.id === bmId || accessRecord?.status === 'approved',
        profilePictureUri: ''
      };
    }

    if (input?.profileId !== undefined && !NUMERIC_ID_RE.test(inputProfileId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '无效的主页 profileId' };
    }
    if (input?.pageInternalId !== undefined && !NUMERIC_ID_RE.test(inputInternalId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '无效的主页 pageInternalId' };
    }
    const inputRawId = typeof input?.rawId === 'string' ? input.rawId.trim() : '';
    if (input?.rawId !== undefined && !NUMERIC_ID_RE.test(inputRawId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '无效的主页数字编号' };
    }
    const rawQuery = typeof input?.query === 'string' ? input.query.trim() : (typeof input?.url === 'string' ? input.url.trim() : '');
    const queryIsBareNumeric = NUMERIC_ID_RE.test(rawQuery);
    const queryUrlProfileId = rawQuery && !queryIsBareNumeric ? extractFixturePageProfileId(rawQuery) : null;
    if (inputProfileId && queryUrlProfileId && inputProfileId !== queryUrlProfileId) {
      return { ok: false, code: 'INVALID_INPUT', message: '传入的 profileId 与链接中的主页编号不一致' };
    }

    let sample = null;
    if (inputProfileId && !inputRawId) {
      sample = SAMPLE_BM_PAGES[inputProfileId] ?? null;
    } else if (queryUrlProfileId) {
      sample = SAMPLE_BM_PAGES[queryUrlProfileId] ?? null;
    } else {
      const lookupId = inputInternalId || inputRawId || (queryIsBareNumeric ? rawQuery : '');
      if (!lookupId) {
        return { ok: false, code: 'READ_FAILED', message: '未找到匹配公共主页或双 ID 解析失败' };
      }
      const matches = Object.values(SAMPLE_BM_PAGES).filter(
        p => p.profileId === lookupId || p.pageInternalId === lookupId
      );
      if (matches.length > 1) {
        return { ok: false, code: 'READ_FAILED', message: '主页编号命中多个公共主页，请改用精确链接' };
      }
      sample = matches[0] ?? null;
    }

    if (!sample) {
      const missingId = inputProfileId || queryUrlProfileId || inputInternalId || inputRawId || rawQuery;
      return { ok: false, code: 'READ_FAILED', message: `未找到编号 ${missingId} 对应的公共主页` };
    }
    if (sample.resolveFailure) {
      return { ok: false, code: sample.resolveFailure.code, message: sample.resolveFailure.message };
    }

    const claimed = new Set(readStore(claimedPagesKey(bmId)) ?? []);
    const accessMap = readStore(pageAccessKey(bmId)) ?? {};
    const ownerBusiness = claimed.has(sample.profileId)
      ? { id: bmId, name: lookupFixtureBmName(bmId) }
      : (sample.ownerBusiness ? { ...sample.ownerBusiness } : null);
    const accessRecord = accessMap[sample.profileId] ?? null;

    return {
      accountId: context.accountId,
      bmId,
      assetType: 'page',
      profileId: sample.profileId,
      pageInternalId: sample.pageInternalId,
      dualIdVerified: true,
      readback: false,
      name: sample.name,
      url: sample.url,
      ownerBusiness,
      permissionToClaim: ownerBusiness?.id === bmId ? 'ALREADY_OWNED' : sample.permissionToClaim,
      businessObjectAssetTypeVariant: sample.variant,
      variant: sample.variant,
      isMixedPermission: sample.isMixedPermission,
      isUnowned: ownerBusiness === null,
      accessStatus: accessRecord?.status ?? null,
      hasTargetBmAccess: ownerBusiness?.id === bmId || accessRecord?.status === 'approved',
      profilePictureUri: ''
    };
  },

  claimBmPage(input, context, extras = {}) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const bmId = input?.bmId ?? context?.bmId;
    const profileId = typeof input?.profileId === 'string' ? input.profileId.trim() : '';
    const pageInternalId = typeof input?.pageInternalId === 'string' ? input.pageInternalId.trim() : '';
    if (!NUMERIC_ID_RE.test(bmId) || !NUMERIC_ID_RE.test(profileId) || !NUMERIC_ID_RE.test(pageInternalId) || input?.dualIdVerified !== true) {
      return { ok: false, code: 'INVALID_INPUT', message: '认领公共主页前必须完成有效的双 ID 五项互证' };
    }

    const sample = SAMPLE_BM_PAGES[profileId];
    if (!sample || sample.resolveFailure || sample.pageInternalId !== pageInternalId) {
      return { ok: false, code: 'INVALID_INPUT', message: '双 ID 与目标主页不匹配，已阻断认领' };
    }

    if (sample.twoStepScenario) {
      const store = extras?.twoStepFixtureStore;
      const targetKey = `bm_add_page:g${bmFixtureResetGen}:${bmId}:${profileId}`;
      if (store && !store.hasVerifiedTarget(context.accountId, targetKey)) {
        const challenge = store.registerScenario({
          accountId: context.accountId,
          scopeId: bmId,
          scenario: sample.twoStepScenario,
          sensitiveAction: 'bm_add_page',
          serverConfirmedNotApplied: true,
          validCode: '123456',
          targetKey
        });
        return {
          ok: false,
          code: 'SECURITY_CHALLENGE',
          message: '触发 Meta 账号级 2FA 安全验证（2136001），请完成 6 位安全验证码校验后继续',
          challenge
        };
      }
      if (!store) {
        return {
          ok: false,
          code: 'SECURITY_CHALLENGE',
          message: '触发 Meta 账号级 2FA 安全验证（2136001），请前往原生页面完成验证后恢复'
        };
      }
    }

    if (sample.firstWriteFault) {
      const faulted = readStore(pageFaultOnceKey(bmId)) ?? {};
      const faultKey = `claim:${profileId}`;
      if (!faulted[faultKey]) {
        faulted[faultKey] = true;
        writeStore(pageFaultOnceKey(bmId), faulted);
        if (sample.firstWriteFault === 'SECURITY_CHALLENGE') {
          return {
            ok: false,
            code: 'SECURITY_CHALLENGE',
            message: '触发 Meta 账号级 2FA 安全验证（2136001），请前往原生页面完成验证后恢复'
          };
        }
        if (sample.firstWriteFault === 'RESULT_UNKNOWN') {
          const claimed = readStore(claimedPagesKey(bmId)) ?? [];
          if (!claimed.includes(profileId)) {
            claimed.push(profileId);
            writeStore(claimedPagesKey(bmId), claimed);
          }
          return {
            ok: false,
            code: 'RESULT_UNKNOWN',
            message: '认领公共主页回执不明确，结果待核验，恢复批次时将先行回查'
          };
        }
      }
    }

    if (sample.ownerBusiness && sample.ownerBusiness.id !== bmId) {
      return { ok: false, code: 'ITEM_FAILED', message: '该主页已归属其他 BM，不可直接认领' };
    }

    const claimed = readStore(claimedPagesKey(bmId)) ?? [];
    if (!claimed.includes(profileId)) {
      claimed.push(profileId);
      writeStore(claimedPagesKey(bmId), claimed);
    }

    return {
      bmId,
      profileId,
      pageInternalId,
      outcome: 'claimed',
      acknowledged: true
    };
  },

  requestBmPageAccess(input, context, extras = {}) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const bmId = input?.bmId ?? context?.bmId;
    const profileId = typeof input?.profileId === 'string' ? input.profileId.trim() : '';
    const pageInternalId = typeof input?.pageInternalId === 'string' ? input.pageInternalId.trim() : '';
    if (!NUMERIC_ID_RE.test(bmId) || !NUMERIC_ID_RE.test(profileId) || !NUMERIC_ID_RE.test(pageInternalId) || input?.dualIdVerified !== true) {
      return { ok: false, code: 'INVALID_INPUT', message: '申请公共主页访问权限前必须完成有效的双 ID 五项互证' };
    }

    const sample = SAMPLE_BM_PAGES[profileId];
    if (!sample || sample.resolveFailure || sample.pageInternalId !== pageInternalId) {
      return { ok: false, code: 'INVALID_INPUT', message: '双 ID 与目标主页不匹配，已阻断申请' };
    }

    const variant = typeof (input?.variant ?? input?.businessObjectAssetTypeVariant) === 'string'
      ? (input.variant ?? input.businessObjectAssetTypeVariant).trim()
      : '';
    if (variant !== sample.variant) {
      return { ok: false, code: 'INVALID_INPUT', message: '主页资产变体不匹配，已阻断跨变体混用' };
    }

    const mapped = resolveFixturePageTaskIds(variant, input?.permissionKeys ?? input?.taskKeys);
    if (!mapped.ok) {
      return { ok: false, code: 'INVALID_INPUT', message: mapped.message };
    }

    if (sample.twoStepScenario) {
      const store = extras?.twoStepFixtureStore;
      const targetKey = `bm_add_page:g${bmFixtureResetGen}:${bmId}:${profileId}`;
      if (store && !store.hasVerifiedTarget(context.accountId, targetKey)) {
        const challenge = store.registerScenario({
          accountId: context.accountId,
          scopeId: bmId,
          scenario: sample.twoStepScenario,
          sensitiveAction: 'bm_add_page',
          serverConfirmedNotApplied: true,
          validCode: '123456',
          targetKey
        });
        return {
          ok: false,
          code: 'SECURITY_CHALLENGE',
          message: '触发 Meta 账号级 2FA 安全验证（2136001），请完成 6 位安全验证码校验后继续',
          challenge
        };
      }
      if (!store) {
        return {
          ok: false,
          code: 'SECURITY_CHALLENGE',
          message: '触发 Meta 账号级 2FA 安全验证（2136001），请前往原生页面完成验证后恢复'
        };
      }
    }

    if (sample.firstWriteFault) {
      const faulted = readStore(pageFaultOnceKey(bmId)) ?? {};
      const faultKey = `request:${profileId}`;
      if (!faulted[faultKey]) {
        faulted[faultKey] = true;
        writeStore(pageFaultOnceKey(bmId), faulted);
        if (sample.firstWriteFault === 'SECURITY_CHALLENGE') {
          return {
            ok: false,
            code: 'SECURITY_CHALLENGE',
            message: '触发 Meta 账号级 2FA 安全验证（2136001），请前往原生页面完成验证后恢复'
          };
        }
        if (sample.firstWriteFault === 'RESULT_UNKNOWN') {
          const accessMap = readStore(pageAccessKey(bmId)) ?? {};
          accessMap[profileId] = {
            status: sample.requestOutcome === 'pending_approval' ? 'pending_approval' : 'approved',
            permissionKeys: input?.permissionKeys ?? ['ANALYZE', 'ADVERTISE']
          };
          writeStore(pageAccessKey(bmId), accessMap);
          return {
            ok: false,
            code: 'RESULT_UNKNOWN',
            message: '申请公共主页访问权限回执不明确，结果待核验，恢复批次时将先行回查'
          };
        }
      }
    }

    const outcome = sample.requestOutcome === 'pending_approval' ? 'pending_approval' : 'approved';
    const accessMap = readStore(pageAccessKey(bmId)) ?? {};
    accessMap[profileId] = {
      status: outcome,
      permissionKeys: input?.permissionKeys ?? ['ANALYZE', 'ADVERTISE']
    };
    writeStore(pageAccessKey(bmId), accessMap);

    return {
      bmId,
      profileId,
      pageInternalId,
      variant: sample.variant,
      permittedTaskIds: mapped.taskIds,
      outcome,
      acknowledged: true
    };
  }
};
