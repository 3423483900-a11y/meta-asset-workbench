// Deep transport module for in-extension pixel sharing agreement acceptance and post-write permission verification.

export function createPixelAcceptTransport({
  callAdsGraph,
  resolveToken,
  buildPath,
  validatePublicInput,
  publicAcknowledgment,
  invalidateBmCaches,
  normalizeTransportFailure,
  readAgreementStatus,
  readReceiverPermissions,
  numericId,
  failure
}) {
  async function verifyPostAccept({ input, context, contract, signal, onAuthFailure, writeData }) {
    const statusContract = {
      ...contract,
      operation: 'readAgreementStatus',
      method: 'GET',
      strategy: contract?.graphqlQueries ? 'graphql' : contract?.strategy
    };
    const statusRes = await readAgreementStatus({
      input: { agreementId: input.agreementId, targetBmId: input.targetBmId },
      context,
      contract: statusContract,
      signal,
      onAuthFailure
    });

    if (!statusRes.ok) {
      return normalizeTransportFailure({
        operation: 'acceptAgreement',
        stage: 'post-accept-status-unverified',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '已提交接受请求，但回查协议状态失败，结果待核验'
      });
    }

    const status = statusRes.data?.status;
    if (status === 'rejected') {
      return normalizeTransportFailure({
        operation: 'acceptAgreement',
        stage: 'post-accept-rejected',
        method: 'POST',
        code: 'AGREEMENT_REJECTED',
        message: '回查确认该共享协议已被拒绝'
      });
    }

    if (status !== 'accepted') {
      return normalizeTransportFailure({
        operation: 'acceptAgreement',
        stage: 'post-accept-still-pending',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '已提交接受请求，回查尚未确认协议生效，结果待核验'
      });
    }

    const pixelIds = Array.isArray(input?.pixelIds) ? input.pixelIds.filter(numericId) : [];
    const verifiedPermissions = {};
    let allGranted = pixelIds.length > 0;

    for (const pixelId of pixelIds) {
      const permContract = {
        ...contract,
        operation: 'readReceiverPermissions',
        method: 'GET',
        strategy: contract?.graphqlQueries ? 'graphql' : contract?.strategy
      };
      const permRes = await readReceiverPermissions({
        input: { targetBmId: input.targetBmId, pixelId },
        context,
        contract: permContract,
        signal,
        onAuthFailure
      });
      if (!permRes.ok) {
        allGranted = false;
        verifiedPermissions[pixelId] = { granted: false, code: permRes.code };
      } else {
        const perms = permRes.data?.permissions ?? {};
        const granted = perms.advertise === true && perms.analyzeEvents === true;
        if (!granted) allGranted = false;
        verifiedPermissions[pixelId] = { granted, permissions: perms };
      }
    }

    const ack = publicAcknowledgment('acceptAgreement', input, {
      ...writeData,
      status: 'accepted'
    });
    return {
      ok: true,
      data: {
        ...ack,
        status: 'accepted',
        permissionsVerified: allGranted,
        verifiedPermissions
      }
    };
  }

  async function acceptAgreement({ input, context, contract, signal, onAuthFailure }) {
    const bad = validatePublicInput('acceptAgreement', input, context);
    if (bad) return bad;

    if (contract?.strategy === 'local' && contract?.mode === 'native-guidance') {
      return failure(
        'NATIVE_ACCEPT_REQUIRED',
        '浏览器会话通道当前配置为原生页引导，请更新契约后重试'
      );
    }

    const tokenRes = await resolveToken(contract, context.bmId, signal);
    if (!tokenRes.ok) return tokenRes;

    const pathRes = buildPath(contract.path, { agreementId: input.agreementId });
    if (!pathRes.ok) return pathRes;

    const requestStatus = contract?.constants?.request_status ?? 'APPROVE';
    const res = await callAdsGraph({
      apiVersion: contract?.apiVersion ?? 'v16.0',
      path: pathRes.data,
      method: 'POST',
      params: {
        method: 'POST',
        request_status: requestStatus
      },
      token: tokenRes.data,
      signal,
      contract,
      onAuthFailure,
      operation: 'acceptAgreement'
    });

    invalidateBmCaches([input?.targetBmId, input?.sourceBmId].filter(numericId));
    if (!res.ok) return res;

    const writeData = res.data ?? {};
    const explicitAck = writeData.success === true || (typeof writeData.id === 'string' && writeData.id.trim().length > 0);
    if (!explicitAck) {
      return normalizeTransportFailure({
        operation: 'acceptAgreement',
        stage: 'unverified-receipt',
        method: 'POST',
        code: 'RESULT_UNKNOWN',
        message: '提交接受回执缺少明确成功标识，结果待核验'
      });
    }

    return verifyPostAccept({ input, context, contract, signal, onAuthFailure, writeData });
  }

  return {
    acceptAgreement
  };
}
