import type { OpsAggregator, OpsEntry, TwoStepRetriggerResult } from '@ext/ui/ops-drawer.mjs';

export const UNRECOVERABLE_CHALLENGE_RE =
  /Passkey|通行密钥|CAPTCHA|Checkpoint|CHALLENGE_LOCKED|验证码连续错误\s*3\s*次|已锁定本次验证|已锁定|错满\s*3\s*次|错误次数已达上限|已安全降级至\s*Meta\s*原生验证|跨源限制|不支持在插件内完成|未下发可用的验证码渠道/i;

export const SECURITY_CHALLENGE_REASON_RE = /安全验证|2136001|SECURITY_CHALLENGE/i;

export type RetriggerHandler = () =>
  | Promise<TwoStepRetriggerResult | void>
  | TwoStepRetriggerResult
  | void;

export function isUnrecoverableTwoStepFallback(
  entry: OpsEntry,
  fallbackLockedBatchIds?: ReadonlySet<string>
): boolean {
  const batch = entry?.batch;
  if (!batch) return false;
  if (fallbackLockedBatchIds?.has(batch.id)) return true;
  if (Boolean(entry.challengeFallback)) return true;
  if (batch.challengeLocked === true || batch.twoStepFallback === true) return true;
  return UNRECOVERABLE_CHALLENGE_RE.test(batch.reason ?? '');
}

export function isSecurityChallengePausedBatch(
  entry: OpsEntry,
  now = Date.now(),
  fallbackLockedBatchIds?: ReadonlySet<string>
): boolean {
  const batch = entry?.batch;
  if (!batch || batch.status !== 'paused' || entry.activeChallenge) return false;
  if (isUnrecoverableTwoStepFallback(entry, fallbackLockedBatchIds)) return false;
  if (Number.isFinite(entry.retryAt) && (entry.retryAt as number) > now) return false;
  if (
    Number.isFinite(entry.platformWait?.retryAt) &&
    (entry.platformWait!.retryAt as number) > now
  ) {
    return false;
  }
  if (entry.sourceRestriction) return false;
  if (
    batch.pauseCode === 'SECURITY_CHALLENGE' ||
    batch.stopCode === 'SECURITY_CHALLENGE' ||
    batch.challengeRequired === true
  ) {
    return true;
  }
  if (SECURITY_CHALLENGE_REASON_RE.test(batch.reason ?? '')) return true;
  return (batch.items ?? []).some(
    (row) => row.status === 'unknown' && SECURITY_CHALLENGE_REASON_RE.test(row.reason ?? '')
  );
}

export function resolveRetriggerHandler(
  entry: OpsEntry,
  opsQueue?: OpsAggregator | null
): RetriggerHandler | null {
  if (!entry?.batch?.id) return null;
  const batchId = entry.batch.id;
  if (typeof entry.onRetriggerChallenge === 'function') {
    if (typeof opsQueue?.retriggerChallenge === 'function') {
      return () => opsQueue.retriggerChallenge!(batchId);
    }
    return () => entry.onRetriggerChallenge!(batchId);
  }
  if (typeof entry.onRetriggerTwoStep === 'function') {
    return () => entry.onRetriggerTwoStep!(batchId);
  }
  if (typeof entry.queue?.retriggerTwoStep === 'function') {
    return () => entry.queue.retriggerTwoStep!(batchId);
  }
  if (typeof entry.queue?.retriggerChallenge === 'function') {
    return () => entry.queue.retriggerChallenge!(batchId);
  }
  return null;
}
