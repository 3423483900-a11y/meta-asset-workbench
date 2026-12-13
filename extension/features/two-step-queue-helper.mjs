// Deep helper for wiring controlled in-extension 2FA (2136001) into headless batch queues and single-shot actions.

export const SECURITY_CHALLENGE_IN_DRAWER_MSG =
  '需要完成账号安全验证，已暂停待发任务；请在弹出的验证窗口输入验证码完成核验';
export const SECURITY_CHALLENGE_FALLBACK_MSG =
  '需要完成账号安全验证，已暂停待发任务；请完成安全验证后恢复';
export const SECURITY_CHALLENGE_CHECK_IN_DRAWER_MSG =
  '回查需要完成账号安全验证，已暂停待发任务；请在弹出的验证窗口输入验证码完成核验';
export const SECURITY_CHALLENGE_CHECK_FALLBACK_MSG =
  '回查需要完成账号安全验证，已暂停待发任务；请完成安全验证后恢复';

export function isSecurityChallengeReason(reason) {
  if (typeof reason !== 'string' || !reason) return false;
  return (
    reason.includes('安全验证') ||
    reason.includes('2FA') ||
    reason.includes('2136001') ||
    reason.includes('验证码')
  );
}

export function handleQueueSecurityChallenge({
  res,
  batchId,
  itemKey,
  stage = 'submit',
  checked = false,
  nativeUrl = '',
  adapter,
  context,
  queue,
  opsQueue,
  openVerificationDrawer,
  sessionSignal,
  onBeforeRegister,
  onVerified,
  onLockedOrFallback
}) {
  if (!res || res.code !== 'SECURITY_CHALLENGE') return null;

  const challenge = res.challenge;
  const hasChallenge = Boolean(batchId && challenge?.challengeId);

  if (hasChallenge) {
    const challengeInfo = {
      ...challenge,
      batchId,
      itemKey,
      stage,
      nativeUrl,
      adapter,
      context,
      onVerified: () => {
        opsQueue?.clearActiveChallenge?.(batchId);
        if (typeof onVerified === 'function') {
          onVerified();
        } else if (stage === 'submit') {
          queue?.requeueChallengeItemAndResume?.(batchId, itemKey);
        } else {
          queue?.resume?.(batchId);
        }
      },
      onLockedOrFallback: fallbackReason => {
        opsQueue?.markChallengeFallback?.(batchId, {
          reason: typeof fallbackReason === 'string' && fallbackReason ? fallbackReason : SECURITY_CHALLENGE_FALLBACK_MSG,
          nativeUrl
        });
        opsQueue?.clearActiveChallenge?.(batchId);
        onLockedOrFallback?.(fallbackReason);
      }
    };

    onBeforeRegister?.(challengeInfo);
    opsQueue?.setActiveChallenge?.(batchId, challengeInfo);
    queueMicrotask(() => {
      if (sessionSignal?.aborted) return;
      if (opsQueue && opsQueue.getActiveChallenge?.(batchId)?.challengeId !== challenge.challengeId) return;
      openVerificationDrawer?.(challengeInfo);
    });

    return {
      kind: 'global-error',
      pauseCode: 'SECURITY_CHALLENGE',
      reason: checked ? SECURITY_CHALLENGE_CHECK_IN_DRAWER_MSG : SECURITY_CHALLENGE_IN_DRAWER_MSG,
      retryAt: res.retryAt,
      ...(checked ? { checked: true } : {}),
      ...(stage === 'submit' && challenge.serverConfirmedNotApplied === true ? { retryableChallenge: true } : {})
    };
  }

  return {
    kind: 'global-error',
    pauseCode: 'SECURITY_CHALLENGE',
    reason: checked ? SECURITY_CHALLENGE_CHECK_FALLBACK_MSG : SECURITY_CHALLENGE_FALLBACK_MSG,
    retryAt: res.retryAt,
    ...(checked ? { checked: true } : {})
  };
}


/**
 * Create a narrow, fail-closed handler to retrigger an expired or lost 2FA challenge
 * after confirming the target item has not already been applied.
 */
export function createChallengeRetriggerHandler({
  scope,
  queue,
  opsQueue,
  openVerificationDrawer,
  sessionSignal,
  nativeUrl = '',
  runCheck,
  runRetriggerSubmit,
  onBeforeRegister,
  onVerified,
  onLockedOrFallback
}) {
  return async function onRetriggerChallenge(batchId) {
    if (sessionSignal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    const existing = opsQueue?.getActiveChallenge?.(batchId);
    if (existing) {
      openVerificationDrawer?.(existing);
      return { ok: true, challenge: existing, message: '当前验证码挑战仍有效，请继续输入验证码' };
    }
    const fallback = opsQueue?.getChallengeFallback?.(batchId);
    if (fallback) {
      return {
        ok: false,
        code: 'CHALLENGE_FALLBACK_REQUIRED',
        message: fallback.reason,
        fallbackNativeUrl: fallback.nativeUrl || nativeUrl
      };
    }

    const platformStop = scope?.adapter?.platformStops?.current?.();
    if (platformStop && platformStop.code !== 'SECURITY_CHALLENGE') {
      return {
        ok: false,
        code: platformStop.code || 'PLATFORM_PAUSED',
        message: platformStop.message || '当前账号存在非 2FA 平台暂停，暂无法重触发验证'
      };
    }

    const snap = queue?.snapshot?.();
    const batch = (snap?.batches ?? []).find(b => b?.id === batchId);
    if (!batch || batch.status !== 'paused') {
      return { ok: false, code: 'INVALID_STATE', message: '目标批次未处于安全验证暂停状态' };
    }

    const retryableItem = (batch.items ?? []).find(
      row => row?.status === 'unknown' && row?.retryableChallenge === true
    );
    const unknownItem = !retryableItem
      ? (batch.items ?? []).find(row => row?.status === 'unknown')
      : null;
    const queuedItem = !retryableItem && !unknownItem
      ? (batch.items ?? []).find(row => row?.status === 'queued')
      : null;

    const targetItem = retryableItem || unknownItem || queuedItem;
    if (!targetItem) {
      return { ok: false, code: 'INVALID_STATE', message: '当前批次没有可重新触发验证的待处理项' };
    }

    const failToNativeFallback = (reason = SECURITY_CHALLENGE_FALLBACK_MSG) => {
      opsQueue?.markChallengeFallback?.(batchId, { reason, nativeUrl });
      return {
        ok: false,
        code: 'CHALLENGE_FALLBACK_REQUIRED',
        message: reason,
        fallbackNativeUrl: nativeUrl
      };
    };

    // If the item is unknown without serverConfirmedNotApplied, verify via readback first (fail-closed if no check).
    if (unknownItem) {
      if (typeof runCheck !== 'function') {
        return {
          ok: false,
          code: 'RETRIGGER_BLOCKED',
          message: '缺少回查校验，为防重复提交已阻断重触发；请先回查或前往 Meta 原生页核验',
          fallbackNativeUrl: nativeUrl
        };
      }
      const checkRes = await runCheck(unknownItem, scope.context, { batchId });
      if (sessionSignal?.aborted) {
        return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
      }
      if (checkRes?.code === 'SECURITY_CHALLENGE') {
        const handled = handleQueueSecurityChallenge({
          res: checkRes,
          batchId,
          itemKey: unknownItem.itemKey,
          stage: 'check',
          checked: true,
          nativeUrl,
          adapter: scope.adapter,
          context: scope.context,
          queue,
          opsQueue,
          openVerificationDrawer,
          sessionSignal,
          onBeforeRegister,
          onVerified,
          onLockedOrFallback
        });
        const fresh = opsQueue?.getActiveChallenge?.(batchId);
        if (fresh) {
          return { ok: true, challenge: fresh, message: handled.reason };
        }
        return failToNativeFallback();
      }
      if (checkRes?.kind === 'success') {
        queue?.markRetriggerResolved?.(batchId, unknownItem.itemKey, checkRes.reason || '回查确认目标项已生效');
        return { ok: true, resolved: true, message: '回查确认目标项已生效，无需重新触发验证' };
      }
      if (checkRes?.confirmedNotApplied !== true) {
        return {
          ok: false,
          code: 'RETRIGGER_BLOCKED',
          message: '回查暂无法确认该项是否已生效，为防重复提交已阻断重触发；请先回查或前往 Meta 原生页核验',
          fallbackNativeUrl: nativeUrl
        };
      }
    }

    if (typeof runRetriggerSubmit !== 'function') {
      return failToNativeFallback();
    }

    const res = await runRetriggerSubmit(targetItem, scope.context, {
      allowSecurityChallengeRetrigger: true,
      batchId
    });
    if (sessionSignal?.aborted) {
      return { ok: false, code: 'IDENTITY_UNVERIFIED', message: '操作环境已切换' };
    }
    if (!res) {
      return { ok: false, code: 'RESULT_UNKNOWN', message: '重新触发安全验证无明确回执' };
    }
    if (res.ok === true) {
      // Transition target item to unknown before resume so batch-queue verifies via readback instead of double-writing.
      queue?.markRetriggerSubmitted?.(batchId, targetItem.itemKey, '安全验证已解除，正在回查该项结果…');
      queue?.resume?.(batchId);
      return { ok: true, resolved: true, message: '账号安全验证已解除，正在回查并继续执行批次' };
    }
    if (res.code === 'SECURITY_CHALLENGE') {
      if (res.challenge?.challengeId) {
        const handled = handleQueueSecurityChallenge({
          res,
          batchId,
          itemKey: targetItem.itemKey,
          stage: queuedItem ? 'beforeSubmit' : 'submit',
          nativeUrl,
          adapter: scope.adapter,
          context: scope.context,
          queue,
          opsQueue,
          openVerificationDrawer,
          sessionSignal,
          onBeforeRegister,
          onVerified,
          onLockedOrFallback
        });
        const fresh = opsQueue?.getActiveChallenge?.(batchId);
        return { ok: true, challenge: fresh ?? res.challenge, message: handled.reason };
      }
      return failToNativeFallback();
    }

    return {
      ok: false,
      code: res.code || 'RETRIGGER_FAILED',
      message: res.message || '重新触发安全验证失败'
    };
  };
}
