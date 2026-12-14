// Deep transport module for Browser Session Graph REST BM member invitation & cancellation
// (strictly isolated from Official Graph v24.0 extension/graph-transport.mjs per ADR-0004 & ADR-0009).

export const WEB_GRAPH_ORIGIN = 'https://graph.facebook.com';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function createBmGraphMemberTransport({
  fetchImpl,
  sessionProvider,
  resolveToken,
  verifyScopeAndGate,
  readMetaJsonResponse,
  normalizeTransportFailure,
  callBizGraphql,
  resolveClientTimezoneId,
  nextReqSeq,
  isNumericId,
  cleanString,
  failure
}) {
  const getRevision = () =>
    typeof sessionProvider?.getSessionRevision === 'function' ? sessionProvider.getSessionRevision() : 0;

  async function callWebGraph({
    apiVersion = 'v25.0',
    path,
    method = 'POST',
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
    if (typeof token !== 'string' || !token.trim() || token.trim() === 'undefined') {
      return failure('AUTH_MISSING', '缺少有效的浏览器会话令牌');
    }

    const gate = await verifyScopeAndGate({ operation, input, context, signal, beforeSend, bound });
    if (!gate.ok) return gate;

    const url = new URL([apiVersion, ...path.map(seg => encodeURIComponent(String(seg)))].join('/'), WEB_GRAPH_ORIGIN);
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
        if (str === 'undefined') {
          return failure('INVALID_INPUT', '请求参数包含非法占位值');
        }
        body.set(key, str);
      }
    }
    body.set('access_token', token);

    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body,
        credentials: 'include',
        cache: 'no-store',
        redirect: 'error',
        signal
      });
    } catch {
      if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
      return normalizeTransportFailure({
        operation,
        stage: 'network',
        method,
        code: 'RESULT_UNKNOWN',
        message: '提交结果待核验'
      });
    }

    // Post-await identity and session revision re-verification (CODING_STANDARDS.md §6.5)
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    const postUserId = await sessionProvider.getCurrentUserId();
    if (!isNumericId(postUserId) || postUserId !== bound.accountId || getRevision() !== bound.revision) {
      return failure('IDENTITY_UNVERIFIED', '当前账号或操作环境已变更，请重新核验');
    }
    const postStop = beforeSend?.({ accountId: postUserId, bmId: context?.bmId });
    if (postStop) return postStop;

    return readMetaJsonResponse(response, contract, operation, onAuthFailure, {
      bound,
      context,
      actorId: gate.accountId,
      bmId: context?.bmId ?? null
    });
  }

  async function handleInviteBmMemberGraphql({ bmId, email, role, input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const inviteOriginSurface = cleanString(contract?.constants?.inviteOriginSurface);
    const roleTaskIds = contract?.constants?.roleTaskIds?.[role];
    if (
      !contract?.graphql?.friendlyName ||
      !contract?.graphql?.docId ||
      !inviteOriginSurface ||
      !Array.isArray(roleTaskIds) ||
      roleTaskIds.length === 0 ||
      !roleTaskIds.every(id => isNumericId(id))
    ) {
      return normalizeTransportFailure({
        operation: 'inviteBmMember',
        stage: 'contract-unconfigured',
        method: 'POST',
        code: 'CONTRACT_UNCONFIGURED',
        message: role === 'ADMIN'
          ? '完全访问权限（ADMIN）邀请契约尚未补全 task_id，已阻断发送'
          : '缺少有效的 BM 成员邀请契约常量配置'
      });
    }

    const gate = await verifyScopeAndGate({ operation: 'inviteBmMember', input, context, signal, beforeSend, bound });
    if (!gate.ok) return gate;

    const res = await callBizGraphql({
      friendlyName: contract.graphql.friendlyName,
      docId: contract.graphql.docId,
      variables: {
        input: {
          actor_id: gate.accountId,
          client_mutation_id: cleanString(input?.clientMutationId) || String(nextReqSeq()),
          business_id: bmId,
          business_emails: [email],
          invite_origin_surface: inviteOriginSurface,
          assets: [],
          auto_assign_access: false,
          business_account_task_ids: [...roleTaskIds],
          use_detailed_coded_exception: true,
          expiry_time: 0,
          is_spark_permission: false,
          client_timezone_id: resolveClientTimezoneId(input)
        }
      },
      bmId,
      signal,
      contract,
      onAuthFailure,
      operation: 'inviteBmMember',
      input,
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    const payload = res.data?.data?.business_settings_invite_business_users;
    const requests = Array.isArray(payload?.business_role_requests) ? payload.business_role_requests : [];
    const firstReq = isPlainObject(requests[0]) ? requests[0] : null;
    const inviteId = cleanString(firstReq?.id);
    const roleRequestStatus = cleanString(firstReq?.role_request_status).toUpperCase();
    const pendingReviewCount = Array.isArray(firstReq?.pending_business_sars) ? firstReq.pending_business_sars.length : 0;
    const expirationTime = Number.isSafeInteger(firstReq?.expiration_time) ? firstReq.expiration_time : null;

    if (firstReq && inviteId && roleRequestStatus === 'PENDING') {
      return {
        ok: true,
        data: {
          bmId,
          role,
          inviteId,
          roleRequestStatus: 'PENDING',
          outcome: 'pending',
          pendingReviewCount,
          ...(expirationTime !== null ? { expirationTime } : {}),
          acknowledged: true
        }
      };
    }
    if (firstReq && inviteId && roleRequestStatus === 'PENDING_INTEGRITY_REVIEW') {
      return {
        ok: true,
        data: {
          bmId,
          role,
          inviteId,
          roleRequestStatus: 'PENDING_INTEGRITY_REVIEW',
          outcome: 'pending_integrity_review',
          pendingReviewCount,
          ...(expirationTime !== null ? { expirationTime } : {}),
          acknowledged: true
        }
      };
    }
    return normalizeTransportFailure({
      operation: 'inviteBmMember',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '邀请成员回执不明确，结果待核验'
    });
  }

  async function handleInviteBmMember({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const bmId = input?.bmId ?? context.bmId;
    const email = cleanString(input?.email);
    const role = input?.role === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE';
    if (!isNumericId(bmId)) return failure('INVALID_INPUT', '业务编号无效');
    if (!EMAIL_RE.test(email)) return failure('INVALID_INPUT', '请输入有效的成员邮箱');
    if (input?.role !== undefined && !['EMPLOYEE', 'ADMIN'].includes(input.role)) {
      return failure('INVALID_INPUT', '不支持的成员权限角色');
    }

    // Respect M2 live-verification boundary (fail-closed): only roles explicitly listed in valid
    // constants.graphRoles may use Graph REST; missing/malformed graphRoles defaults strictly to ['EMPLOYEE']
    // so unverified ADMIN never fails open onto Graph REST.
    const rawGraphRoles = contract?.constants?.graphRoles;
    const effectiveGraphRoles =
      Array.isArray(rawGraphRoles) &&
      rawGraphRoles.length > 0 &&
      rawGraphRoles.every(r => r === 'EMPLOYEE' || r === 'ADMIN')
        ? rawGraphRoles
        : ['EMPLOYEE'];
    const useGraph = contract.strategy === 'graph' && effectiveGraphRoles.includes(role);

    if (!useGraph) {
      return handleInviteBmMemberGraphql({
        bmId,
        email,
        role,
        input,
        context,
        contract,
        signal,
        beforeSend,
        onAuthFailure,
        bound
      });
    }

    const preGate = await verifyScopeAndGate({ operation: 'inviteBmMember', input, context, signal, beforeSend, bound });
    if (!preGate.ok) return preGate;

    const graphTokenContract = {
      ...contract,
      token: contract?.token || 'EAAI',
      fallbackTokens: Array.isArray(contract?.fallbackTokens) ? contract.fallbackTokens : []
    };
    const tokenRes = await resolveToken(graphTokenContract, bmId, signal);
    if (!tokenRes.ok) return tokenRes;

    const res = await callWebGraph({
      apiVersion: contract.apiVersion || 'v25.0',
      path: [bmId, 'business_users'],
      method: 'POST',
      params: { email, role },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'inviteBmMember',
      input,
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    if (isNumericId(res.data?.id)) {
      const rawStatus = cleanString(res.data?.status ?? res.data?.role_request_status).toUpperCase();
      const isIntegrityReview = rawStatus === 'PENDING_INTEGRITY_REVIEW';
      return {
        ok: true,
        data: {
          bmId,
          role,
          inviteId: res.data.id,
          roleRequestStatus: isIntegrityReview ? 'PENDING_INTEGRITY_REVIEW' : 'PENDING',
          outcome: isIntegrityReview ? 'pending_integrity_review' : 'pending',
          acknowledged: true
        }
      };
    }
    return normalizeTransportFailure({
      operation: 'inviteBmMember',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '邀请成员回执不明确，结果待核验'
    });
  }

  async function handleCancelBmInvite({ input, context, contract, signal, beforeSend, onAuthFailure, bound }) {
    const bmId = input?.bmId ?? context.bmId;
    const inviteId = cleanString(input?.inviteId) || cleanString(input?.id);
    if (!isNumericId(bmId) || !inviteId) return failure('INVALID_INPUT', '邀请或 BM 编号无效');

    if (contract.strategy === 'graphql') {
      const res = await callBizGraphql({
        friendlyName: contract.graphql?.friendlyName,
        docId: contract.graphql?.docId,
        variables: { businessRoleRequestID: inviteId },
        bmId,
        signal,
        contract,
        onAuthFailure,
        operation: 'cancelBmInvite',
        input,
        context,
        beforeSend,
        bound
      });
      if (!res.ok) return res;

      const removedId = cleanString(
        res.data?.data?.business_settings_remove_pending_user?.removed_business_role_request_id
      );
      if (removedId && removedId === inviteId) {
        return { ok: true, data: { bmId, inviteId, cancelled: true } };
      }
      return normalizeTransportFailure({
        operation: 'cancelBmInvite',
        stage: 'missing-ack',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '取消邀请回执不明确，结果待核验'
      });
    }

    if (!isNumericId(inviteId)) {
      return failure('INVALID_INPUT', '待处理邀请编号无效');
    }

    const preGate = await verifyScopeAndGate({ operation: 'cancelBmInvite', input, context, signal, beforeSend, bound });
    if (!preGate.ok) return preGate;

    const graphTokenContract = {
      ...contract,
      token: contract?.token || 'EAAB',
      fallbackTokens: Array.isArray(contract?.fallbackTokens) ? contract.fallbackTokens : []
    };
    const tokenRes = await resolveToken(graphTokenContract, bmId, signal);
    if (!tokenRes.ok) return tokenRes;

    // Exact M3 live-verified wire format: POST https://graph.facebook.com/v19.0/{pending_invite_id} (method=delete)
    const res = await callWebGraph({
      apiVersion: contract.apiVersion || 'v19.0',
      path: [inviteId],
      method: 'POST',
      params: { method: 'delete' },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'cancelBmInvite',
      input,
      context,
      beforeSend,
      bound
    });
    if (!res.ok) return res;

    if (res.data?.success === true) {
      return { ok: true, data: { bmId, inviteId, cancelled: true } };
    }
    return normalizeTransportFailure({
      operation: 'cancelBmInvite',
      stage: 'missing-ack',
      method: 'POST',
      code: 'RESULT_UNKNOWN',
      message: '取消邀请回执不明确，结果待核验'
    });
  }

  return {
    callWebGraph,
    handleInviteBmMember,
    handleCancelBmInvite
  };
}
