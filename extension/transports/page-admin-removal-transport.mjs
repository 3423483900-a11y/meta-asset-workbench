// Deep transport module for Page personal admin removal and partner BM removal.

export function createPageAdminRemovalTransport({
  callWwwGraphql,
  verifyScopeAndGate,
  normalizeTransportFailure,
  findPayloadField,
  isNumericId,
  cleanString,
  failure
}) {
  async function handleRemovePagePersonalAdmin({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const adminUserId = cleanString(input?.adminUserId) || cleanString(input?.userId) || cleanString(input?.id);
    const profileId = cleanString(input?.profileId);
    if (!adminUserId || !isNumericId(profileId)) {
      return failure('INVALID_INPUT', '管理员或主页 Profile ID 无效');
    }

    const gate = await verifyScopeAndGate({ signal, beforeSend, bound, context });
    if (!gate.ok) return gate;

    if (adminUserId === gate.accountId || cleanString(input?.userId) === gate.accountId) {
      return normalizeTransportFailure({
        operation: 'removePagePersonalAdmin',
        stage: 'self-protected',
        method: 'POST',
        code: 'SELF_REMOVAL_BLOCKED',
        message: '禁止移除当前登录 FB 账号自身'
      });
    }

    const res = await callWwwGraphql({
      friendlyName: contract?.graphql?.friendlyName,
      docId: contract?.graphql?.docId,
      variables: {
        input: {
          additional_profile_id: profileId,
          admin_id: adminUserId,
          grant_full_control: contract?.constants?.grantFullControl === true,
          actor_id: profileId,
          client_mutation_id: '2'
        }
      },
      av: profileId,
      signal,
      contract,
      onAuthFailure,
      operation: 'removePagePersonalAdmin',
      context,
      beforeSend,
      bound
    });

    if (!res.ok) {
      if (Number(res.diagnostic?.code) === 1675030) {
        return {
          ok: true,
          data: {
            profileId,
            adminUserId,
            removed: true,
            pendingApproval: true,
            outcome: 'pending_approval'
          }
        };
      }
      return res;
    }

    const removed =
      findPayloadField(res.data?.data, 'is_admin_removed') ??
      findPayloadField(res.data?.data, 'is_removed') ??
      findPayloadField(res.data?.data, 'removed') ??
      findPayloadField(res.data?.data, 'success');
    const hasCoreAppNode = Boolean(
      res.data?.data?.core_app_admin_remove ||
      res.data?.data?.profile_plus_remove_core_app_admin
    );

    if (removed === true || (removed === undefined && hasCoreAppNode)) {
      return { ok: true, data: { profileId, adminUserId, removed: true, outcome: 'removed' } };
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

  async function handleRemovePagePartnerBm({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const profileId = cleanString(input?.profileId);
    const agencyId = cleanString(input?.partnerBmId) || cleanString(input?.agencyId) || cleanString(input?.bmId);
    const ownerBmId = cleanString(input?.ownerBmId);
    if (!isNumericId(profileId) || !isNumericId(agencyId)) {
      return failure('INVALID_INPUT', '主页 Profile ID 或合作 BM ID 无效');
    }

    const gate = await verifyScopeAndGate({ signal, beforeSend, bound, context });
    if (!gate.ok) return gate;

    if (ownerBmId && agencyId === ownerBmId) {
      return normalizeTransportFailure({
        operation: 'removePagePartnerBm',
        stage: 'owner-protected',
        method: 'POST',
        code: 'OWNER_BM_REMOVAL_BLOCKED',
        message: '禁止误把归属 BM 当作合作 BM 移除'
      });
    }

    const res = await callWwwGraphql({
      friendlyName: contract?.graphql?.friendlyName,
      docId: contract?.graphql?.docId,
      variables: {
        input: {
          additional_profile_id: profileId,
          agency_id: agencyId,
          actor_id: profileId,
          client_mutation_id: '2'
        }
      },
      av: profileId,
      signal,
      contract,
      onAuthFailure,
      operation: 'removePagePartnerBm',
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    const removed =
      findPayloadField(res.data?.data, 'is_agency_removed') ??
      findPayloadField(res.data?.data, 'is_removed') ??
      findPayloadField(res.data?.data, 'removed') ??
      findPayloadField(res.data?.data, 'success');
    const hasAgencyNode = Boolean(
      res.data?.data?.profile_plus_remove_agency ||
      res.data?.data?.agency_remove
    );

    if (removed === true || (removed === undefined && hasAgencyNode)) {
      return { ok: true, data: { profileId, partnerBmId: agencyId, removed: true, outcome: 'removed' } };
    }
    if (removed === false) {
      return normalizeTransportFailure({
        operation: 'removePagePartnerBm',
        stage: 'rejected',
        method: 'POST',
        code: 'ITEM_FAILED',
        message: '移除主页合作 BM 失败'
      });
    }
    return normalizeTransportFailure({
      operation: 'removePagePartnerBm',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '移除主页合作 BM 回执不明确，结果待核验'
    });
  }

  return {
    handleRemovePagePersonalAdmin,
    handleRemovePagePartnerBm
  };
}
