// Deep transport module for BM ad account acquisition (access request & ownership claim).

const DEFAULT_ACCESS_LEVEL = 'full';
const VALID_ACCESS_LEVELS = new Set(['full', 'advertise', 'view']);

function normalizeAdAccountId(raw) {
  const text = String(raw ?? '').trim().replace(/^act_/i, '');
  return /^\d+$/.test(text) ? text : '';
}

function resolveRoleList(contract, accessLevel) {
  const level = VALID_ACCESS_LEVELS.has(accessLevel) ? accessLevel : DEFAULT_ACCESS_LEVEL;
  const roleMap = contract?.constants?.roleMap;
  const roles = roleMap && typeof roleMap === 'object' ? roleMap[level] : null;
  if (!Array.isArray(roles) || roles.length === 0 || !roles.every(id => typeof id === 'string' && /^\d+$/.test(id))) {
    return null;
  }
  return { level, roles: [...roles] };
}

function readDeepField(root, key) {
  if (!root || typeof root !== 'object') return undefined;
  const queue = [root];
  const seen = new Set();
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    if (Object.hasOwn(cur, key)) return cur[key];
    for (const val of Object.values(cur)) {
      if (val && typeof val === 'object') queue.push(val);
    }
  }
  return undefined;
}

export function createBmAdAccountWriteTransport({
  callBizGraphql,
  callAdsGraph,
  resolveToken,
  verifyScopeAndGate,
  normalizeTransportFailure,
  isNumericId,
  cleanString,
  failure
}) {
  async function handleRequestBmAdAccountAccess({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const bmId = cleanString(input?.bmId ?? context?.bmId);
    const adAccountId = normalizeAdAccountId(input?.adAccountId);
    const requestedLevel = cleanString(input?.accessLevel || contract?.constants?.defaultAccessLevel || DEFAULT_ACCESS_LEVEL);

    if (!isNumericId(bmId) || !adAccountId) {
      return failure('INVALID_INPUT', '请核对目标 BM 与广告账户编号');
    }
    if (!VALID_ACCESS_LEVELS.has(requestedLevel)) {
      return failure('INVALID_INPUT', '不支持的广告账户访问权限级别');
    }

    const resolvedRoles = resolveRoleList(contract, requestedLevel);
    if (!resolvedRoles) {
      return failure('CONTRACT_UNCONFIGURED', '广告账户访问权限角色配置无效');
    }

    const gate = await verifyScopeAndGate({
      operation: 'requestBmAdAccountAccess',
      input,
      context,
      signal,
      beforeSend,
      bound
    });
    if (!gate.ok) return gate;

    const actorId = cleanString(gate.accountId ?? context?.accountId);
    if (!isNumericId(actorId)) {
      return failure('IDENTITY_UNVERIFIED', '当前操作账号身份未核实');
    }

    const res = await callBizGraphql({
      friendlyName: contract?.graphql?.friendlyName,
      docId: contract?.graphql?.docId,
      variables: {
        input: {
          actor_id: actorId,
          client_mutation_id: '1',
          ad_account_id: adAccountId,
          permitted_roles: resolvedRoles.roles,
          permitted_tasks: [],
          requesting_business_id: bmId
        }
      },
      bmId,
      signal,
      contract,
      onAuthFailure,
      operation: 'requestBmAdAccountAccess',
      input,
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    const payload = res.data?.data ?? {};
    const requestNode = payload.business_settings_request_ad_account_access ?? payload.request_ad_account_access ?? null;
    const explicitSuccess =
      readDeepField(requestNode, 'success') ??
      readDeepField(requestNode, 'is_request_sent') ??
      readDeepField(payload, 'success');
    const requestStatus = cleanString(
      readDeepField(requestNode, 'request_status') ??
      readDeepField(requestNode, 'status') ??
      readDeepField(payload, 'request_status')
    ).toUpperCase();

    if (explicitSuccess === false || requestStatus === 'REJECTED' || requestStatus === 'FAILED') {
      return normalizeTransportFailure({
        operation: 'requestBmAdAccountAccess',
        stage: 'rejected',
        method: 'POST',
        code: 'ITEM_FAILED',
        message: '申请广告账户访问权限遭拒，请核对账户状态与 BM 权限'
      });
    }

    const hasExplicitAck =
      explicitSuccess === true ||
      Boolean(requestNode && (requestNode.ad_account?.id || requestNode.ad_account_id || requestStatus === 'APPROVED' || requestStatus === 'PENDING' || requestStatus === 'REQUESTED'));

    if (!hasExplicitAck) {
      return normalizeTransportFailure({
        operation: 'requestBmAdAccountAccess',
        stage: 'missing-ack',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '申请广告账户访问权限回执不明确，结果待核验'
      });
    }

    const outcome = requestStatus === 'APPROVED' ? 'approved' : 'requested';
    return {
      ok: true,
      data: {
        bmId,
        adAccountId,
        mode: 'request',
        accessLevel: resolvedRoles.level,
        outcome,
        acknowledged: true
      }
    };
  }

  async function handleClaimBmAdAccount({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const bmId = cleanString(input?.bmId ?? context?.bmId);
    const adAccountId = normalizeAdAccountId(input?.adAccountId);
    if (!isNumericId(bmId) || !adAccountId) {
      return failure('INVALID_INPUT', '请核对目标 BM 与广告账户编号');
    }

    const gate = await verifyScopeAndGate({
      operation: 'claimBmAdAccount',
      input,
      context,
      signal,
      beforeSend,
      bound
    });
    if (!gate.ok) return gate;

    const tokenRes = await resolveToken(contract, bmId, signal);
    if (!tokenRes.ok) return tokenRes;

    const res = await callAdsGraph({
      apiVersion: contract?.apiVersion ?? 'v16.0',
      path: [bmId, 'owned_ad_accounts'],
      method: 'POST',
      params: {
        method: 'POST',
        adaccount_id: `act_${adAccountId}`
      },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'claimBmAdAccount',
      input,
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    const data = res.data ?? {};
    if (data.success === false) {
      return normalizeTransportFailure({
        operation: 'claimBmAdAccount',
        stage: 'rejected',
        method: 'POST',
        code: 'ITEM_FAILED',
        message: '认领广告账户归属权遭拒，请确认该账户暂无其他归属 BM'
      });
    }

    const returnedId = normalizeAdAccountId(data.ad_account_id ?? data.account_id ?? data.id ?? '');
    if (returnedId && returnedId !== adAccountId) {
      return normalizeTransportFailure({
        operation: 'claimBmAdAccount',
        stage: 'id-mismatch',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '认领回执返回的广告账户编号与请求不符，结果待核验'
      });
    }

    if (data.success !== true && !returnedId) {
      return normalizeTransportFailure({
        operation: 'claimBmAdAccount',
        stage: 'missing-ack',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '认领广告账户归属权回执不明确，结果待核验'
      });
    }

    return {
      ok: true,
      data: {
        bmId,
        adAccountId,
        mode: 'claim',
        ownership: 'owned',
        outcome: 'claimed',
        acknowledged: true
      }
    };
  }

  return {
    handleRequestBmAdAccountAccess,
    handleClaimBmAdAccount
  };
}
