// Sanitized synthetic fixtures for Page Management V2 workbench (zero real credentials or IDs).
const NUMERIC_ID_RE = /^\d+$/;

const memoryStore = new Map();
let fixtureResetGen = 0;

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

export function resetPageFixtureState() {
  fixtureResetGen += 1;
  memoryStore.clear();
  try {
    const ls = globalThis.localStorage;
    if (!ls || typeof ls.length !== 'number' || typeof ls.key !== 'function') return;
    const keys = [];
    for (let i = 0; i < ls.length; i += 1) {
      const k = ls.key(i);
      if (typeof k === 'string' && k.startsWith('page.fixture.v1.')) keys.push(k);
    }
    for (const k of keys) ls.removeItem(k);
  } catch {
    // Ignore cleanup errors when localStorage is unavailable.
  }
}

const invitesKey = pageKey => `page.fixture.v1.invites.${pageKey}`;
const cancelledInvitesKey = pageKey => `page.fixture.v1.cancelled-invites.${pageKey}`;
const removedAdminsKey = pageKey => `page.fixture.v1.removed-admins.${pageKey}`;
const removedPartnerBmsKey = pageKey => `page.fixture.v1.removed-partner-bms.${pageKey}`;

export const FIXTURE_WRONG_PASSWORDS = Object.freeze(['wrong-password', 'bad-pass', 'invalid-password']);
export const FIXTURE_CHALLENGE_PASSWORDS = Object.freeze(['trigger-2136001', 'reauth-2136001']);
export const FIXTURE_UNKNOWN_PASSWORDS = Object.freeze(['unknown-reauth']);

export const SAMPLE_PAGES_BY_ACCOUNT = Object.freeze({
  '10001': Object.freeze([
    Object.freeze({
      pageInternalId: '31001',
      profileId: '61500001001',
      name: '星河个人严选主页',
      category: 'Shopping & Retail',
      ownerBmId: null,
      ownerBmName: '',
      tasks: Object.freeze(['MANAGE', 'CREATE_CONTENT', 'MODERATE', 'ADVERTISE', 'ANALYZE']),
      isPublished: true,
      verificationStatus: 'not_verified',
      adsEligibility: 'eligible',
      assetType: 'page'
    }),
    Object.freeze({
      pageInternalId: '31002',
      profileId: '61500001002',
      name: '星河品牌官方主页',
      category: 'Brand',
      ownerBmId: '20001',
      ownerBmName: '星河工作室',
      tasks: Object.freeze(['MANAGE', 'ADVERTISE', 'ANALYZE']),
      isPublished: true,
      verificationStatus: 'verified',
      adsEligibility: 'eligible',
      assetType: 'page'
    }),
    Object.freeze({
      pageInternalId: '31003',
      profileId: '61500001003',
      name: '晨光测试投放主页',
      category: 'E-commerce Website',
      ownerBmId: '20003',
      ownerBmName: '晨光数字营销',
      tasks: Object.freeze(['MANAGE', 'ADVERTISE']),
      isPublished: true,
      verificationStatus: 'not_verified',
      adsEligibility: 'restricted',
      assetType: 'page'
    }),
    Object.freeze({
      pageInternalId: '31004',
      profileId: null,
      name: '经典模式老主页',
      category: 'Community',
      ownerBmId: '20001',
      ownerBmName: '星河工作室',
      tasks: Object.freeze(['MANAGE', 'CREATE_CONTENT', 'ADVERTISE']),
      isPublished: true,
      verificationStatus: 'verified',
      adsEligibility: 'eligible',
      assetType: 'page'
    })
  ]),
  '10002': Object.freeze([
    Object.freeze({
      pageInternalId: '32001',
      profileId: '61500002001',
      name: '远山品牌主页',
      category: 'Media',
      ownerBmId: '20002',
      ownerBmName: '远山传媒',
      tasks: Object.freeze(['MANAGE', 'ADVERTISE', 'ANALYZE']),
      isPublished: true,
      verificationStatus: 'verified',
      adsEligibility: 'eligible',
      assetType: 'page'
    }),
    Object.freeze({
      pageInternalId: '32002',
      profileId: '61500002002',
      name: '远山个人备选主页',
      category: 'Personal Blog',
      ownerBmId: null,
      ownerBmName: '',
      tasks: Object.freeze(['MANAGE', 'CREATE_CONTENT']),
      isPublished: true,
      verificationStatus: 'not_verified',
      adsEligibility: 'eligible',
      assetType: 'page'
    })
  ])
});

export const SAMPLE_PAGE_TARGET_USERS = Object.freeze({
  'alice.ops': Object.freeze({ userId: '88001', name: 'Alice Ops' }),
  'bob.media': Object.freeze({ userId: '88002', name: 'Bob Media' }),
  'carol.ads': Object.freeze({ userId: '88003', name: 'Carol Ads' }),
  'dave.page': Object.freeze({ userId: '88004', name: 'Dave Page' }),
  'eve.growth': Object.freeze({ userId: '88005', name: 'Eve Growth' }),
  'frank.ops': Object.freeze({ userId: '88006', name: 'Frank Ops' }),
  'unknown.receipt': Object.freeze({ userId: '88901', name: 'Unknown Receipt User' }),
  'challenge.user': Object.freeze({ userId: '88902', name: 'Challenge Trigger User' }),
  'rejected.user': Object.freeze({ userId: '88903', name: 'Rejected Target User' }),
  'ratelimit.user': Object.freeze({ userId: '88904', name: 'Rate Limited User' }),
  'verify.email.user': Object.freeze({ userId: '88905', name: 'Verify Email User' }),
  'verify.picker.user': Object.freeze({ userId: '88906', name: 'Verify Picker User' }),
  'verify.passkey.user': Object.freeze({ userId: '88907', name: 'Verify Passkey User' }),
  '88001': Object.freeze({ userId: '88001', name: 'Alice Ops' }),
  '88002': Object.freeze({ userId: '88002', name: 'Bob Media' }),
  '88003': Object.freeze({ userId: '88003', name: 'Carol Ads' }),
  '88004': Object.freeze({ userId: '88004', name: 'Dave Page' }),
  '88005': Object.freeze({ userId: '88005', name: 'Eve Growth' }),
  '88006': Object.freeze({ userId: '88006', name: 'Frank Ops' }),
  '88901': Object.freeze({ userId: '88901', name: 'Unknown Receipt User' }),
  '88902': Object.freeze({ userId: '88902', name: 'Challenge Trigger User' }),
  '88903': Object.freeze({ userId: '88903', name: 'Rejected Target User' }),
  '88904': Object.freeze({ userId: '88904', name: 'Rate Limited User' }),
  '88905': Object.freeze({ userId: '88905', name: 'Verify Email User' }),
  '88906': Object.freeze({ userId: '88906', name: 'Verify Picker User' }),
  '88907': Object.freeze({ userId: '88907', name: 'Verify Passkey User' })
});

const BLACKLISTED_TARGETS = new Set(['blacklisted.user', '88999']);

export const SAMPLE_PAGE_ROSTERS_BY_ID = Object.freeze({
  '31001': Object.freeze({
    pageInternalId: '31001',
    profileId: '61500001001',
    pageName: '星河个人严选主页',
    owningBusiness: null,
    partnerBms: Object.freeze([]),
    admins: Object.freeze([
      Object.freeze({
        id: '10001',
        adminOrInviteeId: '10001',
        userId: '10001',
        name: '测试账号 A',
        adminType: 'FULL_CONTROL',
        permissions: Object.freeze(['MANAGE', 'CREATE_CONTENT', 'MODERATE', 'ADVERTISE', 'ANALYZE']),
        isVisibleAdmin: true,
        isCurrentViewer: true,
        isPendingRemoval: false,
        canModifyAccessLevel: false,
        canViewerRemoveAdmin: false,
        isMmaAdminUser: false
      }),
      Object.freeze({
        id: '88010',
        adminOrInviteeId: '88010',
        userId: '88010',
        name: '已有个人管理员',
        adminType: 'FULL_CONTROL',
        permissions: Object.freeze(['MANAGE', 'ADVERTISE', 'ANALYZE']),
        isVisibleAdmin: true,
        isCurrentViewer: false,
        isPendingRemoval: false,
        canModifyAccessLevel: true,
        canViewerRemoveAdmin: true,
        isMmaAdminUser: false
      })
    ]),
    pendingInvites: Object.freeze([
      Object.freeze({
        inviteId: '91001',
        cancellable: true,
        container: 'outgoing_core_app_admin_invites',
        inviteeId: '88011',
        inviteeName: '待接受受权人',
        permissions: Object.freeze(['FULL_CONTROL']),
        status: 'PENDING'
      }),
      Object.freeze({
        inviteId: null,
        cancellable: false,
        container: 'outgoing_limited_access_role_admin_invites',
        inviteeId: '88012',
        inviteeName: '无取消标识受权人',
        permissions: Object.freeze(['PARTIAL_ACCESS']),
        status: 'PENDING'
      })
    ]),
    complete: true
  }),
  '31002': Object.freeze({
    pageInternalId: '31002',
    profileId: '61500001002',
    pageName: '星河品牌官方主页',
    owningBusiness: Object.freeze({ id: '20001', name: '星河工作室' }),
    partnerBms: Object.freeze([
      Object.freeze({ id: '20003', name: '晨光数字营销', permittedTaskNames: Object.freeze(['ADVERTISE', 'ANALYZE']) })
    ]),
    admins: Object.freeze([
      Object.freeze({
        id: '10001',
        adminOrInviteeId: '10001',
        userId: '10001',
        name: '测试账号 A',
        adminType: 'FULL_CONTROL',
        permissions: Object.freeze(['MANAGE', 'ADVERTISE', 'ANALYZE']),
        isVisibleAdmin: true,
        isCurrentViewer: true,
        isPendingRemoval: false,
        canModifyAccessLevel: false,
        canViewerRemoveAdmin: false,
        isMmaAdminUser: false
      })
    ]),
    pendingInvites: Object.freeze([]),
    complete: true
  }),
  '31003': Object.freeze({
    pageInternalId: '31003',
    profileId: '61500001003',
    pageName: '晨光测试投放主页',
    owningBusiness: Object.freeze({ id: '20003', name: '晨光数字营销' }),
    partnerBms: Object.freeze([]),
    admins: Object.freeze([
      Object.freeze({
        id: '10001',
        adminOrInviteeId: '10001',
        userId: '10001',
        name: '测试账号 A',
        adminType: 'FULL_CONTROL',
        permissions: Object.freeze(['MANAGE', 'ADVERTISE']),
        isVisibleAdmin: true,
        isCurrentViewer: true,
        isPendingRemoval: false,
        canModifyAccessLevel: false,
        canViewerRemoveAdmin: false,
        isMmaAdminUser: false
      })
    ]),
    pendingInvites: Object.freeze([]),
    complete: false
  })
});

function checkFixtureAccount(context) {
  if (context?.mode !== 'fixture' || !Object.hasOwn(SAMPLE_PAGES_BY_ACCOUNT, context?.accountId)) {
    return { ok: false, code: 'SCOPE_DENIED', message: '当前测试身份上下文无效' };
  }
  return null;
}

function findSamplePage(accountId, profileOrInternalId) {
  const pages = SAMPLE_PAGES_BY_ACCOUNT[accountId] ?? [];
  return pages.find(
    p => p.pageInternalId === profileOrInternalId || (p.profileId && p.profileId === profileOrInternalId)
  ) ?? null;
}

function resolvePageKey(input = {}) {
  const pid = typeof input.profileId === 'string' && NUMERIC_ID_RE.test(input.profileId) ? input.profileId : '';
  const iid = typeof input.pageInternalId === 'string' && NUMERIC_ID_RE.test(input.pageInternalId) ? input.pageInternalId : '';
  return iid || pid || 'unknown';
}

function extractTargetLookupKey(rawTarget) {
  const trimmed = String(rawTarget ?? '').trim();
  if (!trimmed) return '';
  if (NUMERIC_ID_RE.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || !/(?:^|\.)facebook\.com$/i.test(parsed.hostname)) {
      return '';
    }
    if (parsed.pathname === '/profile.php') {
      const id = parsed.searchParams.get('id')?.trim() || '';
      return NUMERIC_ID_RE.test(id) ? id : '';
    }
    const seg = parsed.pathname.replace(/^\/+|\/+$/g, '');
    if (!seg || seg.includes('/')) return '';
    return seg.toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
}

export const fixtureHandlers = {
  listPages(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    if (input?.pageIds !== undefined) {
      if (!Array.isArray(input.pageIds) || !input.pageIds.every(id => typeof id === 'string' && NUMERIC_ID_RE.test(id))) {
        return { ok: false, code: 'INVALID_INPUT', message: '主页 ID 过滤列表无效' };
      }
    }
    if (input?.bmIds !== undefined) {
      if (!Array.isArray(input.bmIds) || !input.bmIds.every(id => typeof id === 'string' && NUMERIC_ID_RE.test(id))) {
        return { ok: false, code: 'INVALID_INPUT', message: 'BM ID 过滤列表无效' };
      }
    }

    const allPages = structuredClone([...(SAMPLE_PAGES_BY_ACCOUNT[context.accountId] ?? [])]);
    const pageSet = input?.pageIds ? new Set(input.pageIds) : null;
    const bmSet = input?.bmIds ? new Set(input.bmIds) : null;

    const items = allPages.filter(page => {
      if (pageSet && !pageSet.has(page.pageInternalId) && (!page.profileId || !pageSet.has(page.profileId))) {
        return false;
      }
      if (bmSet && (!page.ownerBmId || !bmSet.has(page.ownerBmId))) {
        return false;
      }
      return true;
    });

    const pageSize = 2;
    const pageCount = Math.max(1, Math.ceil(allPages.length / pageSize));

    return {
      items,
      totalBeforeFilter: allPages.length,
      pageCount,
      page_info: { has_next_page: false, end_cursor: 'page_cur_final' },
      complete: true
    };
  },

  readPageAdsEligibility(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    if (input?.bmIds !== undefined) {
      if (!Array.isArray(input.bmIds) || !input.bmIds.every(id => typeof id === 'string' && NUMERIC_ID_RE.test(id))) {
        return { ok: false, code: 'INVALID_INPUT', message: 'BM ID 过滤列表无效' };
      }
    }

    const bmFilter = input?.bmIds ? new Set(input.bmIds) : null;
    const allPages = SAMPLE_PAGES_BY_ACCOUNT[context.accountId] ?? [];
    const byPageId = {};
    for (const page of allPages) {
      if (bmFilter && (!page.ownerBmId || !bmFilter.has(page.ownerBmId))) continue;
      if (page.adsEligibility === 'restricted') {
        byPageId[page.pageInternalId] = {
          isRestricted: true,
          status: 'VANILLA_RESTRICTED',
          restrictionType: 'ALE',
          restrictionDate: null
        };
      } else if (page.adsEligibility === 'eligible') {
        byPageId[page.pageInternalId] = {
          isRestricted: false,
          status: 'NOT_RESTRICTED',
          restrictionType: null,
          restrictionDate: null
        };
      }
    }
    return { byPageId, partialFailures: [] };
  },

  resolvePageTargetUser(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const raw = String(input?.target ?? input?.uid ?? input?.url ?? '').trim();
    if (!raw) {
      return { ok: false, code: 'INVALID_INPUT', message: '请输入目标用户的链接或数字 UID' };
    }

    const key = extractTargetLookupKey(raw);
    if (!key) {
      return { ok: false, code: 'INVALID_INPUT', message: '受权人链接或 UID 格式无效' };
    }
    if (BLACKLISTED_TARGETS.has(key)) {
      return { ok: false, code: 'TARGET_BLOCKED', message: '目标受权人在黑名单或不可授权名单内，已拦截' };
    }

    const hit = SAMPLE_PAGE_TARGET_USERS[key];
    if (hit) {
      return { userId: hit.userId, name: hit.name };
    }
    if (NUMERIC_ID_RE.test(key)) {
      return { userId: key, name: `测试受权人 ${key.slice(-4)}` };
    }
    return { ok: false, code: 'ITEM_FAILED', message: `未能解析受权人：${raw}` };
  },

  switchPageProfile(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const profileId = String(input?.profileId || input?.pageInternalId || '').trim();
    const pageInternalId = String(input?.pageInternalId || '').trim();
    if (!NUMERIC_ID_RE.test(profileId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '主页编号无效，无法切换身份' };
    }
    if (profileId === '31999' || pageInternalId === '31999') {
      return {
        ok: false,
        code: 'SECURITY_CHALLENGE',
        message: '触发 Meta 安全验证（2136001），请前往 Meta 原生页面完成验证后恢复'
      };
    }
    if (profileId === '31998' || pageInternalId === '31998') {
      return { ok: false, code: 'ITEM_FAILED', message: '切换公共主页身份失败' };
    }

    return {
      profileId,
      pageInternalId: pageInternalId || profileId,
      switched: true
    };
  },

  reauthPagePassword(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const password = input?.password;
    if (typeof password !== 'string' || password.length === 0) {
      return { ok: false, code: 'INVALID_INPUT', message: '请输入当前 Facebook 登录密码' };
    }
    if (FIXTURE_WRONG_PASSWORDS.includes(password)) {
      return { ok: false, code: 'REAUTH_FAILED', message: '登录密码校验未通过，请确认密码后重试' };
    }
    if (FIXTURE_CHALLENGE_PASSWORDS.includes(password)) {
      return {
        ok: false,
        code: 'SECURITY_CHALLENGE',
        message: '触发 Meta 安全验证（2136001），请前往 Meta 原生页面完成验证后恢复'
      };
    }
    if (FIXTURE_UNKNOWN_PASSWORDS.includes(password)) {
      return { ok: false, code: 'RESULT_UNKNOWN', message: '密码重验回执不明确，结果待核验' };
    }

    const profileId = String(input?.profileId || input?.pageInternalId || '').trim() || null;
    return {
      reauthIsSuccessful: true,
      reauth_is_successful: true,
      profileId
    };
  },

  invitePagePersonalAdmin(input, context, extras = {}) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const targetUserId = String(input?.targetUserId || input?.userId || '').trim();
    const profileId = String(input?.profileId || input?.pageInternalId || '').trim();
    if (!NUMERIC_ID_RE.test(targetUserId) || !NUMERIC_ID_RE.test(profileId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '受权用户或主页编号无效' };
    }

    if (targetUserId === '88902' || profileId === '61500009001') {
      return {
        ok: false,
        code: 'SECURITY_CHALLENGE',
        message: '触发 Meta 安全验证（2136001），请前往 Meta 原生页面完成验证后恢复'
      };
    }
    const twoStepScenarioByTarget = {
      '88905': 'email-only',
      '88906': 'passkey-multi',
      '88907': 'passkey-only'
    };
    const scenario = twoStepScenarioByTarget[targetUserId];
    if (scenario) {
      const store = extras?.twoStepFixtureStore;
      const targetKey = `page_auth:g${fixtureResetGen}:${profileId}:${targetUserId}`;
      if (store && !store.hasVerifiedTarget(context.accountId, targetKey)) {
        const challenge = store.registerScenario({
          accountId: context.accountId,
          scopeId: 'PERSONAL',
          scenario,
          sensitiveAction: 'page_admin_create_invite',
          serverConfirmedNotApplied: true,
          validCode: '123456',
          targetKey
        });
        return {
          ok: false,
          code: 'SECURITY_CHALLENGE',
          message: '触发 Meta 安全验证（2136001），请完成 6 位安全验证码校验后继续',
          challenge
        };
      }
      if (!store) {
        return {
          ok: false,
          code: 'SECURITY_CHALLENGE',
          message: '触发 Meta 安全验证（2136001），请前往 Meta 原生页面完成验证后恢复'
        };
      }
    }
    if (targetUserId === '88901') {
      return {
        profileId,
        targetUserId,
        is_invite_sent: null,
        acknowledged: false
      };
    }
    if (targetUserId === '88903') {
      return { ok: false, code: 'ITEM_FAILED', message: '平台拒绝了本次主页管理员授权邀请' };
    }
    if (targetUserId === '88904') {
      return {
        ok: false,
        code: 'RATE_LIMITED',
        message: '触发平台限流，请稍后重试',
        retryAt: Date.now() + 60000
      };
    }

    const matchedPage = findSamplePage(context.accountId, profileId);
    const pageKey = matchedPage?.pageInternalId || resolvePageKey(input);
    const existing = readStore(invitesKey(pageKey)) ?? [];
    const inviteId = `92${String(existing.length + 1).padStart(3, '0')}`;

    if (!existing.some(row => row.inviteeId === targetUserId)) {
      const targetSample = SAMPLE_PAGE_TARGET_USERS[targetUserId];
      existing.push({
        inviteId,
        cancellable: true,
        container: 'outgoing_core_app_admin_invites',
        inviteeId: targetUserId,
        inviteeName: targetSample?.name || `受权人 ${targetUserId}`,
        permissions: Array.isArray(input?.permissions) && input.permissions.length ? input.permissions : ['FULL_CONTROL'],
        status: 'PENDING'
      });
      writeStore(invitesKey(pageKey), existing);
    }

    return {
      profileId,
      targetUserId,
      is_invite_sent: true,
      isInviteSent: true,
      acknowledged: true,
      inviteId
    };
  },

  readPageAdminPermissions(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const lookupId = String(input?.pageInternalId || input?.profileId || '').trim();
    const matchedPage = lookupId ? findSamplePage(context.accountId, lookupId) : null;
    const baseKey = matchedPage?.pageInternalId || lookupId;
    const sampleRoster = SAMPLE_PAGE_ROSTERS_BY_ID[baseKey];

    const pageInternalId = sampleRoster?.pageInternalId ?? matchedPage?.pageInternalId ?? (NUMERIC_ID_RE.test(lookupId) ? lookupId : null);
    const profileId = sampleRoster?.profileId ?? matchedPage?.profileId ?? null;
    const pageName = sampleRoster?.pageName ?? matchedPage?.name ?? '';

    const removedAdmins = new Set(readStore(removedAdminsKey(baseKey)) ?? []);
    const removedPartnerBms = new Set(readStore(removedPartnerBmsKey(baseKey)) ?? []);
    const cancelledInvites = new Set(readStore(cancelledInvitesKey(baseKey)) ?? []);
    const addedInvites = readStore(invitesKey(baseKey)) ?? [];

    const admins = structuredClone(sampleRoster?.admins ?? []).filter(
      row => !removedAdmins.has(row.id) && !removedAdmins.has(row.userId)
    );
    const pendingInvites = [
      ...structuredClone(sampleRoster?.pendingInvites ?? []),
      ...structuredClone(addedInvites)
    ].filter(inv => !inv.inviteId || !cancelledInvites.has(inv.inviteId));

    const complete = sampleRoster ? sampleRoster.complete !== false : true;

    return {
      actorId: profileId || pageInternalId,
      profileId,
      profile_business_id: profileId,
      pageInternalId,
      delegatePageId: pageInternalId,
      pageName,
      viewerRoleCategory: 'FULL_CONTROL',
      admins,
      pendingInvites,
      pendingAdminChange: null,
      partnerBms: structuredClone(sampleRoster?.partnerBms ?? []).filter(bm => !removedPartnerBms.has(bm.id)),
      pendingAgencyRequestCount: 0,
      owningBusiness: sampleRoster?.owningBusiness ? structuredClone(sampleRoster.owningBusiness) : null,
      pageInfos: {
        core_app_direct_admins_and_invites: { has_next_page: !complete, end_cursor: complete ? null : 'cur_more' },
        full_control_users: { has_next_page: false, end_cursor: null },
        partial_access_users: { has_next_page: false, end_cursor: null },
        pending_agency_business_requests: { has_next_page: false, end_cursor: null }
      },
      complete
    };
  },

  cancelPageAdminInvite(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const inviteId = String(input?.inviteId || input?.id || '').trim();
    if (!inviteId) {
      return { ok: false, code: 'INVALID_INPUT', message: '缺少可用的待处理邀请标识，无法撤销' };
    }
    const lookupId = String(input?.pageInternalId || input?.profileId || '').trim();
    const matchedPage = lookupId ? findSamplePage(context.accountId, lookupId) : null;
    const pageKey = matchedPage?.pageInternalId || resolvePageKey(input);

    const cancelled = readStore(cancelledInvitesKey(pageKey)) ?? [];
    if (!cancelled.includes(inviteId)) {
      cancelled.push(inviteId);
      writeStore(cancelledInvitesKey(pageKey), cancelled);
    }
    return { inviteId, cancelled: true };
  },

  removePagePersonalAdmin(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const adminUserId = String(input?.adminUserId || input?.userId || input?.id || '').trim();
    const profileId = String(input?.profileId || input?.pageInternalId || '').trim();
    if (!adminUserId || !NUMERIC_ID_RE.test(profileId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '管理员或主页编号无效' };
    }
    if (adminUserId === context.accountId) {
      return { ok: false, code: 'SELF_REMOVAL_BLOCKED', message: '禁止移除当前登录账号自身' };
    }

    const matchedPage = findSamplePage(context.accountId, profileId);
    const pageKey = matchedPage?.pageInternalId || resolvePageKey(input);
    const removed = readStore(removedAdminsKey(pageKey)) ?? [];
    if (!removed.includes(adminUserId)) {
      removed.push(adminUserId);
      writeStore(removedAdminsKey(pageKey), removed);
    }
    return { profileId, adminUserId, removed: true };
  },

  removePagePartnerBm(input, context) {
    const denied = checkFixtureAccount(context);
    if (denied) return denied;

    const partnerBmId = String(input?.partnerBmId || input?.agencyId || input?.bmId || '').trim();
    const profileId = String(input?.profileId || input?.pageInternalId || '').trim();
    const ownerBmId = String(input?.ownerBmId || '').trim();
    if (!NUMERIC_ID_RE.test(partnerBmId) || !NUMERIC_ID_RE.test(profileId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '合作 BM 或主页编号无效' };
    }
    if (ownerBmId && partnerBmId === ownerBmId) {
      return { ok: false, code: 'OWNER_BM_REMOVAL_BLOCKED', message: '禁止误把归属 BM 当作合作 BM 移除' };
    }

    const matchedPage = findSamplePage(context.accountId, profileId);
    const pageKey = matchedPage?.pageInternalId || resolvePageKey(input);
    const removed = readStore(removedPartnerBmsKey(pageKey)) ?? [];
    if (!removed.includes(partnerBmId)) {
      removed.push(partnerBmId);
      writeStore(removedPartnerBmsKey(pageKey), removed);
    }
    return { profileId, partnerBmId, removed: true };
  }
};
