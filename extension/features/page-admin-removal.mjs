// Deep feature module for Page personal admin removal and partner BM removal with mandatory guards & password reauth.
import { requiredContracts } from '../contract-adapter.mjs';
import {
  SECURITY_CHALLENGE_FALLBACK_MSG,
  SECURITY_CHALLENGE_IN_DRAWER_MSG
} from './two-step-queue-helper.mjs';

const numericId = value => typeof value === 'string' && /^\d+$/.test(value);
const PAGE_PROFILE_ACCESS_SETTINGS_URL = 'https://www.facebook.com/settings/?tab=profile_access';

export function validateAdminRemovalTarget({ accountId, admin }) {
  if (!admin || typeof admin !== 'object') {
    return { ok: false, code: 'INVALID_INPUT', message: '缺少目标管理员信息' };
  }
  const adminUserId = String(admin.userId || admin.adminOrInviteeId || admin.id || '').trim();
  if (!adminUserId) {
    return { ok: false, code: 'INVALID_INPUT', message: '目标管理员缺少有效编号' };
  }
  if (adminUserId === String(accountId || '').trim() || admin.isSelf === true) {
    return { ok: false, code: 'SELF_REMOVAL_BLOCKED', message: '禁止移除当前登录 FB 账号自身' };
  }
  if (admin.canRemove === false) {
    return { ok: false, code: 'ADMIN_NOT_REMOVABLE', message: '该管理员当前不可移除' };
  }
  return { ok: true, adminUserId };
}

export function validatePartnerBmRemovalTarget({ partnerBm, owningBusiness }) {
  if (!partnerBm || !numericId(String(partnerBm.id || ''))) {
    return { ok: false, code: 'INVALID_INPUT', message: '合作 BM 编号无效' };
  }
  const partnerBmId = String(partnerBm.id).trim();
  const ownerBmId = owningBusiness?.id ? String(owningBusiness.id).trim() : '';
  if (ownerBmId && partnerBmId === ownerBmId) {
    return { ok: false, code: 'OWNER_BM_REMOVAL_BLOCKED', message: '禁止误把归属 BM 当作合作 BM 移除' };
  }
  return { ok: true, partnerBmId, ownerBmId };
}

export function createPageAdminRemovalController({
  getScope,
  ensurePageProfileContext,
  reauthWithPassword,
  appendSanitizedAudit,
  invalidateRosterCache,
  openVerificationDrawer = null,
  sessionSignal
}) {
  function buildSingleActionChallenge({
    res,
    scope,
    operation,
    retryPayload,
    stage = 'write',
    onChallengeVerified,
    onChallengeFallback,
    signal
  }) {
    if (!res || res.code !== 'SECURITY_CHALLENGE') return null;
    if (res.challenge?.challengeId) {
      let pendingPassword = retryPayload.password;
      const clearSecret = () => {
        pendingPassword = '';
      };
      sessionSignal?.addEventListener?.('abort', clearSecret, { once: true });
      signal?.addEventListener?.('abort', clearSecret, { once: true });

      const canAutoRetry = stage !== 'write' || res.challenge.serverConfirmedNotApplied === true;
      const challengeInfo = {
        ...res.challenge,
        stage: 'single-action',
        operation,
        nativeUrl: PAGE_PROFILE_ACCESS_SETTINGS_URL,
        adapter: scope.adapter,
        context: scope.context,
        onVerified: async () => {
          const secret = pendingPassword;
          clearSecret();
          if (sessionSignal?.aborted || signal?.aborted) {
            return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
          }
          if (!canAutoRetry) {
            const unknownRes = {
              ok: false,
              code: 'RESULT_UNKNOWN',
              message: '安全验证已通过，原移除请求结果待核验，请刷新管理员列表确认后再决定是否重试'
            };
            onChallengeVerified?.(unknownRes);
            return unknownRes;
          }
          const retryRes = await executeGuardedRemoval({
            ...retryPayload,
            password: secret,
            onChallengeVerified,
            onChallengeFallback
          });
          onChallengeVerified?.(retryRes);
          return retryRes;
        },
        onLockedOrFallback: fallbackReason => {
          clearSecret();
          onChallengeFallback?.(fallbackReason);
        }
      };
      queueMicrotask(() => {
        if (sessionSignal?.aborted || signal?.aborted) {
          clearSecret();
          return;
        }
        openVerificationDrawer?.(challengeInfo);
      });
      return {
        ok: false,
        code: 'SECURITY_CHALLENGE',
        message: SECURITY_CHALLENGE_IN_DRAWER_MSG,
        challenge: challengeInfo,
        retryableChallenge: canAutoRetry
      };
    }
    return {
      ok: false,
      code: 'SECURITY_CHALLENGE',
      message: SECURITY_CHALLENGE_FALLBACK_MSG
    };
  }

  async function executeGuardedRemoval({
    operation,
    pageInternalId,
    profileId,
    pageName,
    targetPayload,
    password,
    targetLabel,
    signal,
    onChallengeVerified,
    onChallengeFallback
  }) {
    const scope = getScope();
    if (!scope?.ok) return scope ?? { ok: false, code: 'IDENTITY_UNVERIFIED', message: '请先核实当前 FB 账号' };
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }

    const gate = requiredContracts(scope.adapter, ['switchPageProfile', 'reauthPagePassword', operation]);
    if (!gate.ok) return gate;

    if (!numericId(profileId)) {
      return { ok: false, code: 'INVALID_INPUT', message: '缺少主页 Profile ID，无法执行移除操作' };
    }

    const retryPayload = {
      operation,
      pageInternalId,
      profileId,
      pageName,
      targetPayload,
      password,
      targetLabel,
      signal
    };
    const withChallenge = (res, stage) =>
      buildSingleActionChallenge({
        res,
        scope,
        operation,
        retryPayload,
        stage,
        onChallengeVerified,
        onChallengeFallback,
        signal
      });

    const switched = await ensurePageProfileContext(scope, { pageInternalId, profileId, pageName }, signal);
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    if (!switched.ok) return withChallenge(switched, 'preflight') ?? switched;

    const reauthed = await reauthWithPassword(scope, { profileId, password }, signal);
    if (sessionSignal?.aborted || signal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    if (!reauthed.ok) return withChallenge(reauthed, 'preflight') ?? reauthed;

    const res = await scope.adapter.execute(
      operation,
      { pageInternalId, profileId, ...targetPayload },
      scope.context,
      { signal }
    );

    if (!res.ok) {
      const challengeRes = withChallenge(res, 'write');
      appendSanitizedAudit?.({
        action: operation,
        pageInternalId,
        profileId,
        targetLabel,
        status: challengeRes ? 'paused' : 'failed',
        reason: challengeRes ? challengeRes.message : res.message
      });
      return challengeRes ?? res;
    }

    invalidateRosterCache?.(pageInternalId || profileId);
    const pendingApproval = res.data?.pendingApproval === true || res.data?.outcome === 'pending_approval';
    appendSanitizedAudit?.({
      action: operation,
      pageInternalId,
      profileId,
      targetLabel,
      status: 'succeeded',
      reason: pendingApproval ? '已提交移除请求，等待对方批准' : '已成功移除'
    });

    return {
      ok: true,
      data: res.data,
      pendingApproval,
      message: pendingApproval ? '已提交移除管理员请求，等待对方批准' : '移除操作已完成'
    };
  }

  async function removePersonalAdmin({
    pageInternalId,
    profileId,
    pageName,
    admin,
    password,
    signal,
    onChallengeVerified,
    onChallengeFallback
  }) {
    const scope = getScope();
    const accountId = scope?.context?.accountId ?? '';
    const check = validateAdminRemovalTarget({ accountId, admin });
    if (!check.ok) return check;

    return executeGuardedRemoval({
      operation: 'removePagePersonalAdmin',
      pageInternalId,
      profileId,
      pageName,
      targetPayload: {
        adminUserId: check.adminUserId,
        userId: admin.userId || check.adminUserId
      },
      password,
      targetLabel: admin.name ? `${admin.name}（${check.adminUserId}）` : check.adminUserId,
      signal,
      onChallengeVerified,
      onChallengeFallback
    });
  }

  async function removePartnerBm({
    pageInternalId,
    profileId,
    pageName,
    partnerBm,
    owningBusiness,
    password,
    signal,
    onChallengeVerified,
    onChallengeFallback
  }) {
    const check = validatePartnerBmRemovalTarget({ partnerBm, owningBusiness });
    if (!check.ok) return check;

    return executeGuardedRemoval({
      operation: 'removePagePartnerBm',
      pageInternalId,
      profileId,
      pageName,
      targetPayload: {
        partnerBmId: check.partnerBmId,
        agencyId: check.partnerBmId,
        ownerBmId: check.ownerBmId || undefined
      },
      password,
      targetLabel: partnerBm.name ? `${partnerBm.name}（${check.partnerBmId}）` : check.partnerBmId,
      signal,
      onChallengeVerified,
      onChallengeFallback
    });
  }

  return {
    removePersonalAdmin,
    removePartnerBm
  };
}
